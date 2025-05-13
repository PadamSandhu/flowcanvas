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

});
