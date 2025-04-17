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

      const retryResult = await executeWithRetry(
        step.retry,
        async () => this.invokeStepKind(step, resolvedConfig, context, fixtureMap),
        this.sleep
      );
      const output = retryResult.value;
      const completedIso = this.nowIso();
      this.store.upsertStepExecution({
        ...exec,
        status: 'succeeded',
        attempt: retryResult.attempts,
        input: resolvedConfig,
        output,
        startedAt: startedIso,
        completedAt: completedIso,
        durationMs: 0
      });
      this.emit(run.id, 'step_succeeded', { stepName: step.name, output }, step.id);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      this.store.upsertStepExecution({
        ...exec,
        status: 'failed',
        attempt: 1,
        input: resolvedConfig,
        error: errorMessage,
        startedAt: startedIso,
        completedAt: this.nowIso(),
        durationMs: 0
      });
    }
  }

  private async invokeStepKind(
    step: StepDef,
    config: Record<string, unknown>,
    context: ExpressionContext,
    _fixtureMap?: Map<string, ReplayFixture>
  ): Promise<unknown> {
    if (step.kind === 'transform') return config.mapping ?? config;
    if (step.kind === 'http_request') {
      const res = await this.httpTransport({
        url: String(config.url ?? ''),
        method: String(config.method ?? 'POST'),
        headers: {},
        body: config.body
      });
      return res.body;
    }
    return config;
  }
}
