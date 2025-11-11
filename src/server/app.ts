import crypto from 'node:crypto';
import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { streamSSE } from 'hono/streaming';
import { z } from 'zod';
import { DagValidationError, compileDag, computeDagLayout } from '../engine/dag';
import { ContractValidationError } from '../engine/contracts';
import {
  ApprovalAlreadyDecidedError,
  ApprovalExpiredError,
  ApprovalNotFoundError,
  RunNotFoundError,
  WorkflowNotFoundError,
  WorkflowRunner
} from '../engine/runner';
import { ApprovalStatus, StepDef, WorkflowDef } from '../shared/types';
import { SseEventHub, isTerminalSseEvent } from './sse';
import { WorkflowStore } from './store';

const stepKindSchema = z.enum([
  'http_request',
  'transform',
  'condition',
  'human_approval',
  'webhook_emit'
]);

const retryPolicySchema = z.object({
  maxAttempts: z.number().int().min(1).max(10),
  initialDelayMs: z.number().int().min(0).max(60000),
  backoffFactor: z.number().min(1).max(10),
  maxDelayMs: z.number().int().min(0).max(300000).optional(),
  retryableStatuses: z.array(z.number().int()).optional()
});

const stepSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  kind: stepKindSchema,
  config: z.record(z.unknown()),
  inputContract: z.any().optional(),
  outputContract: z.any().optional(),
  retry: retryPolicySchema.optional()
});

const edgeSchema = z.object({
  id: z.string().min(1),
  from: z.string().min(1),
  to: z.string().min(1),
  when: z.string().optional(),
  label: z.string().optional()
});

const createWorkflowSchema = z.object({
  id: z.string().min(1).optional(),
  name: z.string().min(1),
  version: z.number().int().min(1).optional(),
  description: z.string().optional(),
  entryStepId: z.string().min(1).optional(),
  steps: z.array(stepSchema).min(1),
  edges: z.array(edgeSchema)
});

const startRunSchema = z.object({
  input: z.record(z.unknown()).default({})
});

const approvalDecisionSchema = z.object({
  decision: z.enum(['approve', 'reject']),
  actor: z.string().min(1),
  comment: z.string().optional()
});

const replaySchema = z.object({
  input: z.record(z.unknown()).optional()
});

export interface AppDependencies {
  store: WorkflowStore;
  runner: WorkflowRunner;
  hub: SseEventHub;
}

export function createApp(deps: AppDependencies): Hono {
  const { store, runner, hub } = deps;
  const app = new Hono();

  app.use('/api/*', cors());

  app.get('/api/health', (c) => {
    return c.json({
      status: 'ok',
      service: 'flowcanvas',
      timestamp: new Date().toISOString()
    });
  });

  app.get('/api/workflows', (c) => {
    const workflows = store.listWorkflows();
    return c.json({ workflows });
  });

  app.post('/api/workflows', async (c) => {
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = createWorkflowSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          error: 'Workflow payload validation failed',
          issues: parsed.error.issues
        },
        400
      );
    }

    const data = parsed.data;
    try {
      compileDag(data.steps as StepDef[], data.edges, data.entryStepId);
    } catch (err) {
      if (err instanceof DagValidationError) {
        return c.json(
          {
            error: err.message,
            code: err.code,
            details: err.details
          },
          400
        );
      }
      throw err;
    }

    const now = new Date().toISOString();
    const id = data.id ?? `wf_${crypto.randomBytes(5).toString('hex')}`;
    const existing = store.getWorkflow(id);
    const workflow: WorkflowDef = {
      id,
      name: data.name,
      version: data.version ?? (existing ? existing.version + 1 : 1),
      description: data.description ?? '',
      entryStepId: data.entryStepId,
      steps: data.steps as StepDef[],
      edges: data.edges,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };

    store.saveWorkflow(workflow);
    const layout = computeDagLayout(
      workflow.steps,
      workflow.edges,
      workflow.entryStepId
    );
    return c.json({ workflow, layout }, 201);
  });

  app.get('/api/workflows/:id', (c) => {
    const workflow = store.getWorkflow(c.req.param('id'));
    if (!workflow) {
      return c.json({ error: 'Workflow not found' }, 404);
    }
    const layout = computeDagLayout(
      workflow.steps,
      workflow.edges,
      workflow.entryStepId
    );
    const runs = store.listRuns(workflow.id);
    return c.json({ workflow, layout, runs });
  });

  app.post('/api/workflows/:id/runs', async (c) => {
    const workflowId = c.req.param('id');
    let raw: unknown = {};
    try {
      const text = await c.req.text();
      raw = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = startRunSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid run input', issues: parsed.error.issues },
        400
      );
    }

    try {
      const run = await runner.startRun(workflowId, parsed.data.input);
      const detail = runner.getRunDetail(run.id);
      return c.json(detail, 201);
    } catch (err) {
      if (err instanceof WorkflowNotFoundError) {
        return c.json({ error: err.message }, 404);
      }
      if (err instanceof ContractValidationError) {
        return c.json({ error: err.message, issues: err.issues }, 400);
      }
      throw err;
    }
  });

  app.get('/api/runs', (c) => {
    const workflowId = c.req.query('workflowId');
    const runs = store.listRuns(workflowId);
    return c.json({ runs });
  });

  app.get('/api/runs/:runId', (c) => {
    try {
      const detail = runner.getRunDetail(c.req.param('runId'));
      return c.json(detail);
    } catch (err) {
      if (err instanceof RunNotFoundError || err instanceof WorkflowNotFoundError) {
        return c.json({ error: err.message }, 404);
      }
      throw err;
    }
  });

  app.get('/api/approvals', (c) => {
    const statusParam = c.req.query('status') as ApprovalStatus | undefined;
    const approvals = store.listApprovals(statusParam);
    return c.json({ approvals });
  });

  app.post('/api/runs/:runId/approvals/:stepId', async (c) => {
    const runId = c.req.param('runId');
    const stepId = c.req.param('stepId');
    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = approvalDecisionSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid approval decision', issues: parsed.error.issues },
        400
      );
    }

    try {
      await runner.resumeApproval(runId, stepId, parsed.data);
      const detail = runner.getRunDetail(runId);
      return c.json(detail, 200);
    } catch (err) {
      if (
        err instanceof RunNotFoundError ||
        err instanceof ApprovalNotFoundError
      ) {
        return c.json({ error: err.message }, 404);
      }
      if (err instanceof ApprovalAlreadyDecidedError) {
        return c.json({ error: err.message }, 409);
      }
      if (err instanceof ApprovalExpiredError) {
        return c.json({ error: err.message }, 410);
      }
      throw err;
    }
  });

  app.post('/api/runs/:runId/replay', async (c) => {
    const runId = c.req.param('runId');
    let raw: unknown = {};
    try {
      const text = await c.req.text();
      raw = text.length > 0 ? JSON.parse(text) : {};
    } catch {
      return c.json({ error: 'Invalid JSON request body' }, 400);
    }

    const parsed = replaySchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        { error: 'Invalid replay payload', issues: parsed.error.issues },
        400
      );
    }

    try {
      const result = await runner.replayRun(runId, {
        input: parsed.data.input
      });
      return c.json(result, 201);
    } catch (err) {
      if (err instanceof RunNotFoundError || err instanceof WorkflowNotFoundError) {
        return c.json({ error: err.message }, 404);
      }
      throw err;
    }
  });

  app.get('/api/runs/:runId/events', (c) => {
    const runId = c.req.param('runId');
    const run = store.getRun(runId);
    if (!run) {
      return c.json({ error: `Run "${runId}" not found` }, 404);
    }

    const once = c.req.query('once') === '1';

    return streamSSE(c, async (stream) => {
      const history = store.listRunEvents(runId);
      let lastId = 0;
      for (const evt of history) {
        lastId = Math.max(lastId, evt.id);
        await stream.writeSSE({
          id: String(evt.id),
          event: evt.type,
          data: JSON.stringify(evt)
        });
      }

      const latestRun = store.getRun(runId);
      const alreadyDone =
        latestRun &&
        (latestRun.status === 'succeeded' ||
          latestRun.status === 'failed' ||
          latestRun.status === 'cancelled');

      if (once || alreadyDone) {
        return;
      }

      await new Promise<void>((resolve) => {
        let closed = false;
        const finish = () => {
          if (closed) return;
          closed = true;
          clearInterval(keepAlive);
          unsubscribe();
          resolve();
        };

        const unsubscribe = hub.subscribe(runId, (evt) => {
          if (evt.id <= lastId) return;
          lastId = evt.id;
          void stream
            .writeSSE({
              id: String(evt.id),
              event: evt.type,
              data: JSON.stringify(evt)
            })
            .then(() => {
              if (isTerminalSseEvent(evt.type)) {
                finish();
              }
            })
            .catch(() => {
              finish();
            });
        });

        const keepAlive = setInterval(() => {
          void stream
            .writeSSE({
              event: 'ping',
              data: JSON.stringify({ timestamp: new Date().toISOString() })
            })
            .catch(() => finish());
        }, 15000);

        stream.onAbort(() => {
          finish();
        });
      });
    });
  });

  return app;
}
