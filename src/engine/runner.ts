import crypto from 'node:crypto';
import {
  ApprovalRequest,
  ReplayDiffEntry,
  ReplayFixture,
  ReplayReport,
  RunDetailResponse,
  SseEventType,
  StepDef,
  StepExecution,
  WorkflowDef,
  WorkflowRun
} from '../shared/types';
import { CompiledDag, compileDag } from './dag';
import { validateStepContract } from './contracts';
import {
  ExpressionContext,
  evaluateCondition,
  resolveValue
} from './expressions';
import {
  RetryableStepError,
  SleepFn,
  executeWithRetry
} from './retry';
import { SseEventHub } from '../server/sse';
import { WorkflowStore } from '../server/store';

export class WorkflowNotFoundError extends Error {
  constructor(workflowId: string) {
    super(`Workflow "${workflowId}" not found`);
    this.name = 'WorkflowNotFoundError';
  }
}

export class RunNotFoundError extends Error {
  constructor(runId: string) {
    super(`Run "${runId}" not found`);
    this.name = 'RunNotFoundError';
  }
}

export class ApprovalNotFoundError extends Error {
  constructor(runId: string, stepId: string) {
    super(`Approval request for run "${runId}" step "${stepId}" not found`);
    this.name = 'ApprovalNotFoundError';
  }
}

export class ApprovalAlreadyDecidedError extends Error {
  constructor(status: string) {
    super(`Approval request already resolved with status "${status}"`);
    this.name = 'ApprovalAlreadyDecidedError';
  }
}

export class ApprovalExpiredError extends Error {
  constructor(expiresAt: string) {
    super(`Approval request expired at ${expiresAt}`);
    this.name = 'ApprovalExpiredError';
  }
}

export interface HttpRequestInput {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: unknown;
  timeoutMs?: number;
}

export interface HttpResponseOutput {
  status: number;
  body: unknown;
}

export type HttpTransport = (req: HttpRequestInput) => Promise<HttpResponseOutput>;

export interface ApprovalDecisionInput {
  decision: 'approve' | 'reject';
  actor: string;
  comment?: string;
}

export interface RunnerOptions {
  store: WorkflowStore;
  hub?: SseEventHub;
  httpTransport?: HttpTransport;
  clock?: () => Date;
  sleep?: SleepFn;
}

function simulatedTransport(req: HttpRequestInput): HttpResponseOutput {
  const payload =
    req.body && typeof req.body === 'object'
      ? (req.body as Record<string, unknown>)
      : {};
  if (req.url.includes('risk')) {
    const amount = Number(payload.amount ?? 0);
    const score = amount >= 10000 ? 84 : amount >= 2500 ? 48 : 16;
    const tier = score >= 75 ? 'high' : score >= 40 ? 'medium' : 'low';
    return {
      status: 200,
      body: {
        score,
        tier,
        flagged: score >= 75,
        evaluatedAt: new Date().toISOString()
      }
    };
  }
  if (req.url.includes('compliance')) {
    return {
      status: 200,
      body: {
        sanctionsClear: true,
        jurisdiction: String(payload.country ?? 'US'),
        checked: true
      }
    };
  }
  if (req.url.includes('payout') || req.url.includes('settlement')) {
    return {
      status: 200,
      body: {
        disbursed: true,
        transferId: `tr_${crypto.randomBytes(4).toString('hex')}`,
        amount: payload.amount ?? 0
      }
    };
  }
  return {
    status: 200,
    body: {
      ok: true,
      url: req.url,
      method: req.method,
      echo: payload
    }
  };
}

export async function defaultHttpTransport(
  req: HttpRequestInput
): Promise<HttpResponseOutput> {
  if (req.url.startsWith('sim://')) {
    return simulatedTransport(req);
  }
  const controller = new AbortController();
  const timeout = setTimeout(
    () => controller.abort(),
    req.timeoutMs ?? 10000
  );
  try {
    const res = await fetch(req.url, {
      method: req.method,
      headers: {
        'content-type': 'application/json',
        ...req.headers
      },
      body:
        req.body !== undefined && req.method !== 'GET'
          ? JSON.stringify(req.body)
          : undefined,
      signal: controller.signal
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = text.length > 0 ? JSON.parse(text) : null;
    } catch {
      parsed = text;
    }
    return { status: res.status, body: parsed };
  } finally {
    clearTimeout(timeout);
  }
}

function collectChangedFields(
  a: unknown,
  b: unknown,
  prefix = ''
): string[] {
  if (Object.is(a, b)) return [];
  if (
    a === null ||
    b === null ||
    typeof a !== 'object' ||
    typeof b !== 'object' ||
    Array.isArray(a) ||
    Array.isArray(b)
  ) {
    if (JSON.stringify(a) === JSON.stringify(b)) return [];
    return [prefix || '<root>'];
  }

  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keys = new Set([...Object.keys(objA), ...Object.keys(objB)]);
  const diffs: string[] = [];

  for (const key of keys) {
    const nextPath = prefix ? `${prefix}.${key}` : key;
    if (!(key in objA) || !(key in objB)) {
      diffs.push(nextPath);
    } else {
      diffs.push(...collectChangedFields(objA[key], objB[key], nextPath));
    }
  }
  return diffs;
}

export class WorkflowRunner {
  private readonly store: WorkflowStore;
  private readonly hub: SseEventHub;
  private readonly httpTransport: HttpTransport;
  private readonly clock: () => Date;
  private readonly sleep?: SleepFn;

  constructor(options: RunnerOptions) {
    this.store = options.store;
    this.hub = options.hub ?? new SseEventHub();
    this.httpTransport = options.httpTransport ?? defaultHttpTransport;
    this.clock = options.clock ?? (() => new Date());
    this.sleep = options.sleep;
  }

  getEventHub(): SseEventHub {
    return this.hub;
  }

  private nowIso(): string {
    return this.clock().toISOString();
  }

  private emit(
    runId: string,
    type: SseEventType,
    payload: Record<string, unknown>,
    stepId?: string
  ): void {
    const record = this.store.appendRunEvent(
      runId,
      type,
      payload,
      stepId,
      this.nowIso()
    );
    this.hub.publish(record);
  }

  async startRun(
    workflowId: string,
    input: Record<string, unknown>,
    opts?: { runId?: string; replayFromRunId?: string; fixtures?: Map<string, ReplayFixture> }
  ): Promise<WorkflowRun> {
    const workflow = this.store.getWorkflow(workflowId);
    if (!workflow) {
      throw new WorkflowNotFoundError(workflowId);
    }

    const compiled = compileDag(workflow.steps, workflow.edges, workflow.entryStepId);
    const now = this.nowIso();
    const runId = opts?.runId ?? `run_${crypto.randomBytes(6).toString('hex')}`;

    const run: WorkflowRun = {
      id: runId,
      workflowId: workflow.id,
      workflowVersion: workflow.version,
      status: 'running',
      input,
      replayFromRunId: opts?.replayFromRunId,
      startedAt: now,
      updatedAt: now
    };
    this.store.createRun(run);

    for (const stepId of compiled.topoOrder) {
      const step = compiled.stepMap.get(stepId)!;
      this.store.upsertStepExecution({
        id: `exec_${crypto.randomBytes(6).toString('hex')}`,
        runId,
        stepId: step.id,
        stepName: step.name,
        kind: step.kind,
        status: 'queued',
        attempt: 0
      });
    }

    this.emit(runId, 'run_started', {
      workflowId: workflow.id,
      workflowName: workflow.name,
      replayFromRunId: opts?.replayFromRunId ?? null
    });

    return this.advanceRun(runId, workflow, compiled, opts?.fixtures);
  }

  async resumeApproval(
    runId: string,
    stepId: string,
    decisionInput: ApprovalDecisionInput
  ): Promise<WorkflowRun> {
    const run = this.store.getRun(runId);
    if (!run) throw new RunNotFoundError(runId);

    const workflow = this.store.getWorkflow(run.workflowId);
    if (!workflow) throw new WorkflowNotFoundError(run.workflowId);

    const approval = this.store.getApprovalRequest(runId, stepId);
    if (!approval) throw new ApprovalNotFoundError(runId, stepId);

    if (approval.status !== 'pending') {
      throw new ApprovalAlreadyDecidedError(approval.status);
    }

    const nowDate = this.clock();
    const nowIso = nowDate.toISOString();
    const stepExec = this.store.getStepExecution(runId, stepId);
    if (!stepExec) throw new ApprovalNotFoundError(runId, stepId);

    const compiled = compileDag(workflow.steps, workflow.edges, workflow.entryStepId);

    if (nowDate.getTime() > new Date(approval.expiresAt).getTime()) {
      const expired: ApprovalRequest = {
        ...approval,
        status: 'expired',
        actor: decisionInput.actor,
        comment: decisionInput.comment,
        decidedAt: nowIso
      };
      this.store.upsertApprovalRequest(expired);
      this.store.upsertStepExecution({
        ...stepExec,
        status: 'failed',
        error: `Approval expired at ${approval.expiresAt}`,
        completedAt: nowIso,
        durationMs: stepExec.startedAt
          ? Math.max(0, nowDate.getTime() - new Date(stepExec.startedAt).getTime())
          : 0
      });
      this.emit(
        runId,
        'step_failed',
        { stepName: stepExec.stepName, reason: 'approval_expired' },
        stepId
      );
      await this.advanceRun(runId, workflow, compiled);
      throw new ApprovalExpiredError(approval.expiresAt);
    }

    if (decisionInput.decision === 'reject') {
      const rejected: ApprovalRequest = {
        ...approval,
        status: 'rejected',
        actor: decisionInput.actor,
        comment: decisionInput.comment,
        decidedAt: nowIso
      };
      this.store.upsertApprovalRequest(rejected);
      const output = {
        approved: false,
        actor: decisionInput.actor,
        comment: decisionInput.comment ?? '',
        decidedAt: nowIso
      };
      this.store.upsertStepExecution({
        ...stepExec,
        status: 'failed',
        output,
        error: `Rejected by ${decisionInput.actor}${decisionInput.comment ? `: ${decisionInput.comment}` : ''}`,
        completedAt: nowIso,
        durationMs: stepExec.startedAt
          ? Math.max(0, nowDate.getTime() - new Date(stepExec.startedAt).getTime())
          : 0
      });
      this.store.saveReplayFixture({
        id: `fix_${crypto.randomBytes(6).toString('hex')}`,
        runId,
        stepId,
        kind: 'human_approval',
        output,
        capturedAt: nowIso
      });
      this.emit(
        runId,
        'approval_resolved',
        {
          decision: 'reject',
          actor: decisionInput.actor,
          comment: decisionInput.comment ?? ''
        },
        stepId
      );
      this.emit(
        runId,
        'step_failed',
        { stepName: stepExec.stepName, actor: decisionInput.actor },
        stepId
      );
      return this.advanceRun(runId, workflow, compiled);
    }

    const approved: ApprovalRequest = {
      ...approval,
      status: 'approved',
      actor: decisionInput.actor,
      comment: decisionInput.comment,
      decidedAt: nowIso
    };
    this.store.upsertApprovalRequest(approved);

    const output = {
      approved: true,
      actor: decisionInput.actor,
      comment: decisionInput.comment ?? '',
      decidedAt: nowIso
    };
    const stepDef = compiled.stepMap.get(stepId);
    if (stepDef?.outputContract) {
      validateStepContract(stepId, 'output', stepDef.outputContract, output);
    }

    this.store.upsertStepExecution({
      ...stepExec,
      status: 'succeeded',
      output,
      completedAt: nowIso,
      durationMs: stepExec.startedAt
        ? Math.max(0, nowDate.getTime() - new Date(stepExec.startedAt).getTime())
        : 0
    });
    this.store.saveReplayFixture({
      id: `fix_${crypto.randomBytes(6).toString('hex')}`,
      runId,
      stepId,
      kind: 'human_approval',
      output,
      capturedAt: nowIso
    });
    this.store.updateRun({
      ...run,
      status: 'running',
      updatedAt: nowIso
    });

    this.emit(
      runId,
      'approval_resolved',
      {
        decision: 'approve',
        actor: decisionInput.actor,
        comment: decisionInput.comment ?? ''
      },
      stepId
    );
    this.emit(
      runId,
      'step_succeeded',
      { stepName: stepExec.stepName, output },
      stepId
    );

    return this.advanceRun(runId, workflow, compiled);
  }

  async replayRun(
    baselineRunId: string,
    opts?: { input?: Record<string, unknown> }
  ): Promise<{ run: WorkflowRun; report: ReplayReport }> {
    const baselineRun = this.store.getRun(baselineRunId);
    if (!baselineRun) throw new RunNotFoundError(baselineRunId);

    const workflow = this.store.getWorkflow(baselineRun.workflowId);
    if (!workflow) throw new WorkflowNotFoundError(baselineRun.workflowId);

    const baselineSteps = this.store.getStepExecutions(baselineRunId);
    const fixtures = this.store.listReplayFixtures(baselineRunId);
    const fixtureMap = new Map<string, ReplayFixture>();
    for (const fixture of fixtures) {
      fixtureMap.set(fixture.stepId, fixture);
    }

    const replayRun = await this.startRun(
      workflow.id,
      opts?.input ?? baselineRun.input,
      {
        replayFromRunId: baselineRunId,
        fixtures: fixtureMap
      }
    );

    const replaySteps = this.store.getStepExecutions(replayRun.id);
    const baselineById = new Map(baselineSteps.map((s) => [s.stepId, s]));
    const replayById = new Map(replaySteps.map((s) => [s.stepId, s]));
    const allStepIds = Array.from(
      new Set([
        ...workflow.steps.map((s) => s.id),
        ...baselineSteps.map((s) => s.stepId),
        ...replaySteps.map((s) => s.stepId)
      ])
    );

    const entries: ReplayDiffEntry[] = allStepIds.map((stepId) => {
      const base = baselineById.get(stepId);
      const rep = replayById.get(stepId);
      const stepName = rep?.stepName ?? base?.stepName ?? stepId;

      if (!base && rep) {
        return {
          stepId,
          stepName,
          statusChanged: true,
          replayStatus: rep.status,
          diffKind: 'added',
          replayOutput: rep.output,
          changedFields: ['<added>']
        };
      }
      if (base && !rep) {
        return {
          stepId,
          stepName,
          statusChanged: true,
          baselineStatus: base.status,
          diffKind: 'removed',
          baselineOutput: base.output,
          changedFields: ['<removed>']
        };
      }

      const statusChanged = base!.status !== rep!.status;
      const changedFields = collectChangedFields(base!.output, rep!.output);
      const diffKind =
        statusChanged || changedFields.length > 0 ? 'changed' : 'unchanged';

      return {
        stepId,
        stepName,
        statusChanged,
        baselineStatus: base!.status,
        replayStatus: rep!.status,
        diffKind,
        baselineOutput: base!.output,
        replayOutput: rep!.output,
        changedFields
      };
    });

    const report: ReplayReport = {
      baselineRunId,
      replayRunId: replayRun.id,
      workflowId: workflow.id,
      matched: entries.every((e) => e.diffKind === 'unchanged'),
      entries,
      createdAt: this.nowIso()
    };

    return { run: replayRun, report };
  }

  getRunDetail(runId: string): RunDetailResponse {
    const run = this.store.getRun(runId);
    if (!run) throw new RunNotFoundError(runId);
    const workflow = this.store.getWorkflow(run.workflowId);
    if (!workflow) throw new WorkflowNotFoundError(run.workflowId);
    return {
      run,
      workflow,
      steps: this.store.getStepExecutions(runId),
      approvals: this.store.listRunApprovals(runId),
      events: this.store.listRunEvents(runId),
      fixtures: this.store.listReplayFixtures(runId)
    };
  }

  private async advanceRun(
    runId: string,
    workflow: WorkflowDef,
    compiled: CompiledDag,
    fixtureMap?: Map<string, ReplayFixture>
  ): Promise<WorkflowRun> {
    let run = this.store.getRun(runId)!;

    while (true) {
      const execList = this.store.getStepExecutions(runId);
      const execMap = new Map(execList.map((e) => [e.stepId, e]));
      const context = this.buildContext(run, execList);

      const readyStepIds: string[] = [];
      let skippedAny = false;

      for (const stepId of compiled.topoOrder) {
        const exec = execMap.get(stepId);
        if (!exec || exec.status !== 'queued') continue;

        const parentEdges = compiled.parents.get(stepId) ?? [];
        const allParentsTerminal = parentEdges.every((edge) => {
          const p = execMap.get(edge.from);
          return (
            p !== undefined &&
            (p.status === 'succeeded' || p.status === 'skipped' || p.status === 'failed')
          );
        });

        if (!allParentsTerminal) continue;

        if (parentEdges.length === 0) {
          readyStepIds.push(stepId);
          continue;
        }

        const hasActiveEdge = parentEdges.some((edge) => {
          const p = execMap.get(edge.from);
          if (!p || p.status !== 'succeeded') return false;
          if (!edge.when || edge.when.trim().length === 0) return true;
          return evaluateCondition(edge.when, context);
        });

        if (!hasActiveEdge) {
          const now = this.nowIso();
          this.store.upsertStepExecution({
            ...exec,
            status: 'skipped',
            completedAt: now,
            durationMs: 0
          });
          this.emit(runId, 'step_skipped', { stepName: exec.stepName }, stepId);
          skippedAny = true;
          continue;
        }

        readyStepIds.push(stepId);
      }

      if (readyStepIds.length === 0 && !skippedAny) {
        break;
      }

      if (readyStepIds.length > 0) {
        await Promise.all(
          readyStepIds.map((stepId) =>
            this.executeStep(
              run,
              workflow,
              compiled.stepMap.get(stepId)!,
              execMap.get(stepId)!,
              context,
              fixtureMap
            )
          )
        );
      }
    }

    const finalSteps = this.store.getStepExecutions(runId);
    const hasWaitingApproval = finalSteps.some(
      (s) => s.status === 'waiting_approval'
    );
    const failedSteps = finalSteps.filter((s) => s.status === 'failed');
    const now = this.nowIso();

    if (hasWaitingApproval) {
      run = this.store.updateRun({
        ...run,
        status: 'waiting_approval',
        updatedAt: now
      });
      return run;
    }

    if (failedSteps.length > 0) {
      const errorMsg = failedSteps
        .map((s) => `${s.stepId}: ${s.error ?? 'failed'}`)
        .join('; ');
      run = this.store.updateRun({
        ...run,
        status: 'failed',
        error: errorMsg,
        updatedAt: now,
        completedAt: now
      });
      this.emit(runId, 'run_failed', { error: errorMsg });
      return run;
    }

    const sinkOutputs: Record<string, unknown> = {};
    let lastOutput: unknown;
    for (const step of finalSteps) {
      if (step.status !== 'succeeded') continue;
      const outEdges = compiled.children.get(step.stepId) ?? [];
      const hasSucceededChild = outEdges.some((edge) => {
        const child = finalSteps.find((s) => s.stepId === edge.to);
        return child?.status === 'succeeded';
      });
      if (!hasSucceededChild) {
        sinkOutputs[step.stepId] = step.output;
        lastOutput = step.output;
      }
    }

    const runOutput = {
      final: lastOutput,
      results: sinkOutputs
    };

    run = this.store.updateRun({
      ...run,
      status: 'succeeded',
      output: runOutput,
      updatedAt: now,
      completedAt: now
    });
    this.emit(runId, 'run_completed', { output: runOutput });
    return run;
  }

  private buildContext(
    run: WorkflowRun,
    executions: StepExecution[]
  ): ExpressionContext {
    const steps: Record<string, { output?: unknown; status?: string }> = {};
    for (const exec of executions) {
      steps[exec.stepId] = {
        output: exec.output,
        status: exec.status
      };
    }
    return {
      input: run.input,
      steps,
      run: {
        id: run.id,
        workflowId: run.workflowId,
        workflowVersion: run.workflowVersion
      },
      env: process.env
    };
  }

  private async executeStep(
    run: WorkflowRun,
    workflow: WorkflowDef,
    step: StepDef,
    exec: StepExecution,
    context: ExpressionContext,
    fixtureMap?: Map<string, ReplayFixture>
  ): Promise<void> {
    const startedDate = this.clock();
    const startedIso = startedDate.toISOString();
    const resolvedConfig = resolveValue(step.config, context) as Record<
      string,
      unknown
    >;

    this.store.upsertStepExecution({
      ...exec,
      status: 'running',
      attempt: 1,
      input: resolvedConfig,
      startedAt: startedIso
    });
    this.emit(
      run.id,
      'step_started',
      { stepName: step.name, kind: step.kind },
      step.id
    );

    try {
      if (step.inputContract) {
        validateStepContract(step.id, 'input', step.inputContract, resolvedConfig);
      }

      if (step.kind === 'human_approval') {
        const fixture = fixtureMap?.get(step.id);
        if (fixture) {
          const out = fixture.output as Record<string, unknown>;
          const completedIso = this.nowIso();
          if (out && out.approved === false) {
            this.store.upsertStepExecution({
              ...exec,
              status: 'failed',
              attempt: 1,
              input: resolvedConfig,
              output: out,
              error: `Replayed rejection by ${String(out.actor ?? 'reviewer')}`,
              startedAt: startedIso,
              completedAt: completedIso,
              durationMs: 0
            });
            this.emit(run.id, 'step_failed', { stepName: step.name, replayed: true }, step.id);
            return;
          }
          if (step.outputContract) {
            validateStepContract(step.id, 'output', step.outputContract, out);
          }
          this.store.upsertStepExecution({
            ...exec,
            status: 'succeeded',
            attempt: 1,
            input: resolvedConfig,
            output: out,
            startedAt: startedIso,
            completedAt: completedIso,
            durationMs: 0
          });
          this.emit(
            run.id,
            'step_succeeded',
            { stepName: step.name, output: out, replayed: true },
            step.id
          );
          return;
        }

        const timeoutSeconds = Number(resolvedConfig.timeoutSeconds ?? 3600);
        const expiresAt = new Date(
          startedDate.getTime() + timeoutSeconds * 1000
        ).toISOString();
        const prompt = String(resolvedConfig.prompt ?? `Approve step ${step.name}`);
        const approverRole = String(resolvedConfig.approverRole ?? 'operations');
        const payload =
          resolvedConfig.metadata && typeof resolvedConfig.metadata === 'object'
            ? (resolvedConfig.metadata as Record<string, unknown>)
            : resolvedConfig;

        const approval: ApprovalRequest = {
          id: `apr_${crypto.randomBytes(6).toString('hex')}`,
          runId: run.id,
          stepId: step.id,
          workflowId: workflow.id,
          prompt,
          approverRole,
          status: 'pending',
          payload,
          createdAt: startedIso,
          expiresAt
        };
        this.store.upsertApprovalRequest(approval);
        this.store.upsertStepExecution({
          ...exec,
          status: 'waiting_approval',
          attempt: 1,
          input: resolvedConfig,
          startedAt: startedIso
        });
        this.emit(
          run.id,
          'approval_required',
          {
            approvalId: approval.id,
            stepName: step.name,
            prompt,
            approverRole,
            expiresAt
          },
          step.id
        );
        return;
      }

      const retryResult = await executeWithRetry(
        step.retry,
        async (attempt) => {
          this.store.upsertStepExecution({
            ...exec,
            status: 'running',
            attempt,
            input: resolvedConfig,
            startedAt: startedIso
          });
          return this.invokeStepKind(step, resolvedConfig, context, fixtureMap);
        },
        this.sleep
      );

      let output = retryResult.value;
      if (step.outputContract) {
        output = validateStepContract(
          step.id,
          'output',
          step.outputContract,
          output
        );
      }

      const completedDate = this.clock();
      const completedIso = completedDate.toISOString();
      const durationMs = Math.max(
        0,
        completedDate.getTime() - startedDate.getTime()
      );

      this.store.upsertStepExecution({
        ...exec,
        status: 'succeeded',
        attempt: retryResult.attempts,
        input: resolvedConfig,
        output,
        startedAt: startedIso,
        completedAt: completedIso,
        durationMs
      });

      if (
        (step.kind === 'http_request' || step.kind === 'webhook_emit') &&
        !fixtureMap
      ) {
        this.store.saveReplayFixture({
          id: `fix_${crypto.randomBytes(6).toString('hex')}`,
          runId: run.id,
          stepId: step.id,
          kind: step.kind,
          output,
          capturedAt: completedIso
        });
      }

      this.emit(
        run.id,
        'step_succeeded',
        { stepName: step.name, attempt: retryResult.attempts, output },
        step.id
      );
    } catch (err) {
      const completedDate = this.clock();
      const completedIso = completedDate.toISOString();
      const errorMessage = err instanceof Error ? err.message : String(err);
      const attempts =
        typeof (err as { attempts?: unknown })?.attempts === 'number'
          ? (err as { attempts: number }).attempts
          : 1;

      this.store.upsertStepExecution({
        ...exec,
        status: 'failed',
        attempt: attempts,
        input: resolvedConfig,
        error: errorMessage,
        startedAt: startedIso,
        completedAt: completedIso,
        durationMs: Math.max(0, completedDate.getTime() - startedDate.getTime())
      });
      this.emit(
        run.id,
        'step_failed',
        { stepName: step.name, attempt: attempts, error: errorMessage },
        step.id
      );
    }
  }

  private async invokeStepKind(
    step: StepDef,
    config: Record<string, unknown>,
    context: ExpressionContext,
    fixtureMap?: Map<string, ReplayFixture>
  ): Promise<unknown> {
    if (
      fixtureMap &&
      (step.kind === 'http_request' || step.kind === 'webhook_emit')
    ) {
      const fixture = fixtureMap.get(step.id);
      if (fixture) {
        return fixture.output;
      }
    }

    switch (step.kind) {
      case 'http_request': {
        const url = String(config.url ?? '');
        const method = String(config.method ?? 'POST').toUpperCase();
        const headers =
          config.headers && typeof config.headers === 'object'
            ? (config.headers as Record<string, string>)
            : {};
        const timeoutMs =
          typeof config.timeoutMs === 'number' ? config.timeoutMs : undefined;
        const res = await this.httpTransport({
          url,
          method,
          headers,
          body: config.body,
          timeoutMs
        });
        if (res.status >= 400) {
          throw new RetryableStepError(
            `HTTP ${res.status} from ${url}`,
            {
              statusCode: res.status,
              nonRetryable: res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429
            }
          );
        }
        if (res.body && typeof res.body === 'object' && !Array.isArray(res.body)) {
          return res.body;
        }
        return { status: res.status, data: res.body };
      }

      case 'transform': {
        if (config.mapping && typeof config.mapping === 'object') {
          return config.mapping;
        }
        if (Array.isArray(config.merge)) {
          const merged: Record<string, unknown> = {};
          for (const part of config.merge) {
            if (part && typeof part === 'object' && !Array.isArray(part)) {
              Object.assign(merged, part);
            }
          }
          return merged;
        }
        if (Array.isArray(config.pick)) {
          const picked: Record<string, unknown> = {};
          for (const key of config.pick) {
            const k = String(key);
            if (k in context.input) {
              picked[k] = context.input[k];
            }
          }
          return picked;
        }
        return config;
      }

      case 'condition': {
        const expr = String(config.expression ?? 'false');
        const passed = evaluateCondition(expr, context);
        return {
          passed,
          branch: passed
            ? String(config.trueBranch ?? 'true')
            : String(config.falseBranch ?? 'false'),
          expression: expr
        };
      }

      case 'webhook_emit': {
        const url = String(config.url ?? '');
        const eventType = String(config.eventType ?? 'workflow.event');
        const payload = config.payload ?? {};
        const body = {
          eventType,
          runId: context.run?.id,
          workflowId: context.run?.workflowId,
          payload
        };
        const secret = typeof config.secret === 'string' ? config.secret : undefined;
        const headers: Record<string, string> = {};
        if (secret) {
          const sig = crypto
            .createHmac('sha256', secret)
            .update(JSON.stringify(body))
            .digest('hex');
          headers['x-flowcanvas-signature'] = `sha256=${sig}`;
        }
        const res = await this.httpTransport({
          url,
          method: 'POST',
          headers,
          body
        });
        if (res.status >= 400) {
          throw new RetryableStepError(`Webhook delivery failed with HTTP ${res.status}`, {
            statusCode: res.status
          });
        }
        return {
          delivered: true,
          status: res.status,
          eventType,
          signatureIncluded: Boolean(secret)
        };
      }

      default:
        throw new Error(`Unsupported step kind "${step.kind}"`);
    }
  }
}
