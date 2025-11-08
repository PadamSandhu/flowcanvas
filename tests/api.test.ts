import { describe, expect, it } from 'vitest';
import { WorkflowRunner } from '../src/engine/runner';
import { createApp } from '../src/server/app';
import { buildSeedWorkflows } from '../src/server/seed-data';
import { SseEventHub } from '../src/server/sse';
import { WorkflowStore } from '../src/server/store';

async function createTestServer() {
  const store = await WorkflowStore.create(':memory:');
  const hub = new SseEventHub();
  const runner = new WorkflowRunner({ store, hub });
  for (const wf of buildSeedWorkflows()) {
    store.saveWorkflow(wf);
  }
  const app = createApp({ store, runner, hub });
  return { app, store, runner, hub };
}

describe('Hono HTTP & SSE API', () => {
  it('returns health status and rejects cyclic workflow graphs with 400', async () => {
    const { app, store } = await createTestServer();

    const healthRes = await app.request('/api/health');
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { status: string; service: string };
    expect(health.status).toBe('ok');
    expect(health.service).toBe('flowcanvas');

    const badRes = await app.request('/api/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Cyclic Pipeline',
        steps: [
          { id: 'step_a', name: 'Step A', kind: 'transform', config: {} },
          { id: 'step_b', name: 'Step B', kind: 'transform', config: {} }
        ],
        edges: [
          { id: 'e1', from: 'step_a', to: 'step_b' },
          { id: 'e2', from: 'step_b', to: 'step_a' }
        ]
      })
    });

    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { code: string };
    expect(badJson.code).toBe('CYCLE_DETECTED');
    store.close();
  });

  it('creates workflows, executes runs, approves gates, replays, and streams SSE events', async () => {
    const { app, store } = await createTestServer();

    const createRes = await app.request('/api/workflows', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'wf_release_check',
        name: 'Canary Release Approval',
        description: 'Requires SRE approval before webhook emit',
        steps: [
          {
            id: 'prep',
            name: 'Prepare Release',
            kind: 'transform',
            config: { mapping: { service: '{{input.service}}' } }
          },
          {
            id: 'gate',
            name: 'SRE Gate',
            kind: 'human_approval',
            config: {
              prompt: 'Approve release for {{input.service}}',
              approverRole: 'release_captain'
            }
          },
          {
            id: 'emit',
            name: 'Emit Release Hook',
            kind: 'webhook_emit',
            config: {
              url: 'sim://webhooks/release',
              eventType: 'release.promoted',
              payload: { service: '{{steps.prep.output.service}}' }
            }
          }
        ],
        edges: [
          { id: 'r1', from: 'prep', to: 'gate' },
          { id: 'r2', from: 'gate', to: 'emit' }
        ]
      })
    });
    expect(createRes.status).toBe(201);

    const startRes = await app.request('/api/workflows/wf_release_check/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ input: { service: 'ledger-settlement-api' } })
    });
    expect(startRes.status).toBe(201);
    const started = (await startRes.json()) as {
      run: { id: string; status: string };
    };
    expect(started.run.status).toBe('waiting_approval');

    const approveRes = await app.request(
      `/api/runs/${started.run.id}/approvals/gate`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          decision: 'approve',
          actor: 'elena.rodriguez@sre',
          comment: 'Canary p99 steady'
        })
      }
    );
    expect(approveRes.status).toBe(200);
    const approved = (await approveRes.json()) as {
      run: { status: string };
      steps: Array<{ stepId: string; status: string }>;
    };
    expect(approved.run.status).toBe('succeeded');
    expect(approved.steps.find((s) => s.stepId === 'emit')?.status).toBe(
      'succeeded'
    );

    const replayRes = await app.request(`/api/runs/${started.run.id}/replay`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({})
    });
    expect(replayRes.status).toBe(201);
    const replay = (await replayRes.json()) as {
      report: { matched: boolean };
    };
    expect(replay.report.matched).toBe(true);

    const sseRes = await app.request(`/api/runs/${started.run.id}/events`);
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get('content-type')).toContain('text/event-stream');
    const sseBody = await sseRes.text();
    expect(sseBody).toContain('event: run_started');
    expect(sseBody).toContain('event: approval_required');
    expect(sseBody).toContain('event: approval_resolved');
    expect(sseBody).toContain('event: run_completed');

    store.close();
  });

  it('lists workflows, approvals, and returns 409 on duplicate approval decision', async () => {
    const { app, store } = await createTestServer();

    const wfListRes = await app.request('/api/workflows');
    expect(wfListRes.status).toBe(200);
    const wfList = (await wfListRes.json()) as { workflows: Array<{ id: string }> };
    expect(wfList.workflows.length).toBeGreaterThanOrEqual(3);

    const startRes = await app.request('/api/workflows/wf_config_rollout/runs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        input: { service: 'ledger-api', revision: 'sha_94f1c', region: 'us-east-1' }
      })
    });
    const started = (await startRes.json()) as { run: { id: string } };

    const aprRes = await app.request('/api/approvals?status=pending');
    expect(aprRes.status).toBe(200);
    const aprJson = (await aprRes.json()) as {
      approvals: Array<{ runId: string; stepId: string }>;
    };
    expect(aprJson.approvals.some((a) => a.runId === started.run.id)).toBe(true);

    const firstDecision = await app.request(
      `/api/runs/${started.run.id}/approvals/sre_approval`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', actor: 'ravi.kumar@sre' })
      }
    );
    expect(firstDecision.status).toBe(200);

    const duplicateDecision = await app.request(
      `/api/runs/${started.run.id}/approvals/sre_approval`,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ decision: 'approve', actor: 'ravi.kumar@sre' })
      }
    );
    expect(duplicateDecision.status).toBe(409);

    const missingRun = await app.request('/api/runs/run_nonexistent');
    expect(missingRun.status).toBe(404);
    store.close();
  });
});
