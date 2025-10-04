import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  ApprovalExpiredError,
  WorkflowRunner
} from '../src/engine/runner';
import { WorkflowDef } from '../src/shared/types';
import { SseEventHub } from '../src/server/sse';
import { WorkflowStore } from '../src/server/store';

function createPayoutWorkflow(now: string): WorkflowDef {
  return {
    id: 'wf_payout_test',
    name: 'Treasury Payout Pipeline',
    version: 1,
    description: 'Parallel risk + compliance checks with conditional approval gate',
    entryStepId: 'prepare',
    createdAt: now,
    updatedAt: now,
    steps: [
      {
        id: 'prepare',
        name: 'Normalize Request',
        kind: 'transform',
        config: {
          mapping: {
            vendorId: '{{input.vendorId}}',
            amount: '{{input.amount}}'
          }
        }
      },
      {
        id: 'enrich_risk',
        name: 'Enrich Risk Score',
        kind: 'http_request',
        config: {
          url: 'https://risk.internal.example/score',
          method: 'POST',
          body: { amount: '{{steps.prepare.output.amount}}' }
        },
        retry: {
          maxAttempts: 3,
          initialDelayMs: 1,
          backoffFactor: 2
        }
      },
      {
        id: 'check_sanctions',
        name: 'Sanctions Screening',
        kind: 'http_request',
        config: {
          url: 'https://compliance.internal.example/screen',
          method: 'POST',
          body: { vendorId: '{{steps.prepare.output.vendorId}}' }
        }
      },
      {
        id: 'gate_condition',
        name: 'Evaluate Approval Threshold',
        kind: 'condition',
        config: {
          expression: '{{steps.enrich_risk.output.score}} >= 75'
        }
      },
      {
        id: 'treasury_gate',
        name: 'Treasury Approval Gate',
        kind: 'human_approval',
        config: {
          prompt: 'Approve payout for {{input.vendorId}}',
          approverRole: 'treasury_lead',
          timeoutSeconds: 600
        }
      },
      {
        id: 'auto_release',
        name: 'Auto Release',
        kind: 'transform',
        config: {
          mapping: { mode: 'auto', amount: '{{input.amount}}' }
        }
      },
      {
        id: 'settle',
        name: 'Disburse Settlement',
        kind: 'webhook_emit',
        config: {
          url: 'https://hooks.internal.example/settle',
          eventType: 'payout.disbursed',
          secret: 'sec_demo_123',
          payload: {
            vendorId: '{{input.vendorId}}',
            riskScore: '{{steps.enrich_risk.output.score}}'
          }
        }
      }
    ],
    edges: [
      { id: 'e1', from: 'prepare', to: 'enrich_risk' },
      { id: 'e2', from: 'prepare', to: 'check_sanctions' },
      { id: 'e3', from: 'enrich_risk', to: 'gate_condition' },
      { id: 'e4', from: 'check_sanctions', to: 'gate_condition' },
      {
        id: 'e5',
        from: 'gate_condition',
        to: 'treasury_gate',
        when: '{{steps.gate_condition.output.passed}} == true'
      },
      {
        id: 'e6',
        from: 'gate_condition',
        to: 'auto_release',
        when: '{{steps.gate_condition.output.passed}} == false'
      },
      { id: 'e7', from: 'treasury_gate', to: 'settle' },
      { id: 'e8', from: 'auto_release', to: 'settle' }
    ]
  };
}

describe('WorkflowRunner durable execution, approvals, retries, and replay', () => {
  it('retries transient HTTP failures and completes parallel fan-out/join', async () => {
    const store = await WorkflowStore.create(':memory:');
    const now = '2025-07-01T12:00:00.000Z';
    store.saveWorkflow(createPayoutWorkflow(now));

    let riskCalls = 0;
    const order: string[] = [];
    const runner = new WorkflowRunner({
      store,
      clock: () => new Date(now),
      sleep: async () => {},
      httpTransport: async (req) => {
        if (req.url.includes('/score')) {
          riskCalls += 1;
          if (riskCalls < 3) {
            return { status: 503, body: { error: 'upstream busy' } };
          }
          order.push('enrich_risk');
          return { status: 200, body: { score: 22, tier: 'low' } };
        }
        if (req.url.includes('/screen')) {
          order.push('check_sanctions');
          return { status: 200, body: { clear: true } };
        }
        order.push('settle');
        return { status: 200, body: { ack: true } };
      }
    });

    const run = await runner.startRun('wf_payout_test', {
      vendorId: 'vnd_harbor_cloud',
      amount: 950
    });

    expect(run.status).toBe('succeeded');
    expect(riskCalls).toBe(3);
    expect(order[order.length - 1]).toBe('settle');

    const detail = runner.getRunDetail(run.id);
    const riskExec = detail.steps.find((s) => s.stepId === 'enrich_risk')!;
    const gateExec = detail.steps.find((s) => s.stepId === 'treasury_gate')!;
    const autoExec = detail.steps.find((s) => s.stepId === 'auto_release')!;
    expect(riskExec.attempt).toBe(3);
    expect(gateExec.status).toBe('skipped');
    expect(autoExec.status).toBe('succeeded');
    store.close();
  });

  it('persists checkpoint at human_approval to SQLite and resumes after fresh store reload', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flowcanvas-test-'));
    const dbFile = path.join(tmpDir, 'workflow.sqlite');
    let currentTime = new Date('2025-07-10T10:00:00.000Z');

    const storeA = await WorkflowStore.create(dbFile);
    storeA.saveWorkflow(createPayoutWorkflow(currentTime.toISOString()));

    const runnerA = new WorkflowRunner({
      store: storeA,
      clock: () => currentTime,
      httpTransport: async (req) => {
        if (req.url.includes('/score')) {
          return { status: 200, body: { score: 88, tier: 'high' } };
        }
        return { status: 200, body: { clear: true } };
      }
    });

    const paused = await runnerA.startRun('wf_payout_test', {
      vendorId: 'vnd_meridian_freight',
      amount: 24000
    });

    expect(paused.status).toBe('waiting_approval');
    storeA.close();

    currentTime = new Date('2025-07-10T10:05:00.000Z');
    const storeB = await WorkflowStore.create(dbFile);
    const runnerB = new WorkflowRunner({
      store: storeB,
      clock: () => currentTime,
      httpTransport: async () => ({ status: 200, body: { settled: true } })
    });

    const resumed = await runnerB.resumeApproval(paused.id, 'treasury_gate', {
      decision: 'approve',
      actor: 'nadia.patel@treasury',
      comment: 'Verified invoice #INV-9041'
    });

    expect(resumed.status).toBe('succeeded');
    const detail = runnerB.getRunDetail(paused.id);
    expect(detail.steps.find((s) => s.stepId === 'settle')?.status).toBe(
      'succeeded'
    );
    expect(detail.approvals[0].status).toBe('approved');
    expect(detail.approvals[0].actor).toBe('nadia.patel@treasury');

    storeB.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('halts cleanly on rejection and enforces approval expiry deadlines', async () => {
    const store = await WorkflowStore.create(':memory:');
    let clockTime = new Date('2025-08-01T08:00:00.000Z');
    store.saveWorkflow(createPayoutWorkflow(clockTime.toISOString()));

    const runner = new WorkflowRunner({
      store,
      clock: () => clockTime,
      httpTransport: async (req) => {
        if (req.url.includes('/score')) {
          return { status: 200, body: { score: 91, tier: 'high' } };
        }
        return { status: 200, body: { clear: true } };
      }
    });

    const runReject = await runner.startRun('wf_payout_test', {
      vendorId: 'vnd_westport',
      amount: 19000
    });
    const rejected = await runner.resumeApproval(
      runReject.id,
      'treasury_gate',
      {
        decision: 'reject',
        actor: 'marcus.chen@treasury',
        comment: 'Missing W-9 verification'
      }
    );
    expect(rejected.status).toBe('failed');
    expect(
      runner.getRunDetail(runReject.id).steps.find((s) => s.stepId === 'settle')
        ?.status
    ).toBe('skipped');

    const runExpire = await runner.startRun('wf_payout_test', {
      vendorId: 'vnd_atlas_cargo',
      amount: 31000
    });
    clockTime = new Date('2025-08-01T08:20:00.000Z');

    await expect(
      runner.resumeApproval(runExpire.id, 'treasury_gate', {
        decision: 'approve',
        actor: 'nadia.patel@treasury'
      })
    ).rejects.toThrowError(ApprovalExpiredError);

    expect(store.getRun(runExpire.id)?.status).toBe('failed');
    expect(
      store.getApprovalRequest(runExpire.id, 'treasury_gate')?.status
    ).toBe('expired');
    store.close();
  });

  it('replays captured external fixtures deterministically and diffs changed outputs', async () => {
    const store = await WorkflowStore.create(':memory:');
    const hub = new SseEventHub();
    const now = '2025-09-01T14:00:00.000Z';
    store.saveWorkflow(createPayoutWorkflow(now));

    let transportCalls = 0;
    const runner = new WorkflowRunner({
      store,
      hub,
      clock: () => new Date(now),
      httpTransport: async (req) => {
        transportCalls += 1;
        if (req.url.includes('/score')) {
          return { status: 200, body: { score: 30, tier: 'low' } };
        }
        return { status: 200, body: { clear: true } };
      }
    });

    const baseline = await runner.startRun('wf_payout_test', {
      vendorId: 'vnd_pacific_freight',
      amount: 1200
    });
    expect(baseline.status).toBe('succeeded');
    const callsDuringBaseline = transportCalls;

    const sameReplay = await runner.replayRun(baseline.id);
    expect(transportCalls).toBe(callsDuringBaseline);
    expect(sameReplay.report.matched).toBe(true);
    expect(
      sameReplay.report.entries.every((e) => e.diffKind === 'unchanged')
    ).toBe(true);

    const diffReplay = await runner.replayRun(baseline.id, {
      input: { vendorId: 'vnd_pacific_freight', amount: 4500 }
    });
    expect(transportCalls).toBe(callsDuringBaseline);
    expect(diffReplay.report.matched).toBe(false);
    const prepareDiff = diffReplay.report.entries.find(
      (e) => e.stepId === 'prepare'
    )!;
    expect(prepareDiff.diffKind).toBe('changed');
    expect(prepareDiff.changedFields).toContain('amount');
    store.close();
  });

  it('fails cleanly on step contract violation and skips retries on 400 HTTP errors', async () => {
    const store = await WorkflowStore.create(':memory:');
    const now = '2025-09-05T09:00:00.000Z';
    const wf = createPayoutWorkflow(now);
    wf.steps[1].outputContract = {
      type: 'object',
      properties: {
        score: { type: 'number', required: true, min: 0, max: 100 }
      }
    };
    store.saveWorkflow(wf);

    let httpCalls = 0;
    const runner = new WorkflowRunner({
      store,
      clock: () => new Date(now),
      sleep: async () => {},
      httpTransport: async (req) => {
        if (req.url.includes('/score')) {
          httpCalls += 1;
          return { status: 400, body: { error: 'invalid vendorId' } };
        }
        return { status: 200, body: { clear: true } };
      }
    });

    const failedRun = await runner.startRun('wf_payout_test', {
      vendorId: 'vnd_bad',
      amount: 500
    });
    expect(failedRun.status).toBe('failed');
    expect(httpCalls).toBe(1);
    expect(failedRun.error).toContain('HTTP 400');
    store.close();
  });
});
