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

});
