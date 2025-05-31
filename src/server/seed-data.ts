import { WorkflowRunner } from '../engine/runner';
import { WorkflowDef } from '../shared/types';
import { WorkflowStore } from './store';

export function buildSeedWorkflows(now = new Date().toISOString()): WorkflowDef[] {
  return [
    {
      id: 'wf_payout_auth',
      name: 'Vendor Payout Authorization',
      version: 1,
      description:
        'Parallel fraud scoring and sanctions screening with conditional treasury approval gate before settlement disbursement.',
      entryStepId: 'validate_request',
      createdAt: now,
      updatedAt: now,
      steps: [
        {
          id: 'validate_request',
          name: 'Validate Payout Payload',
          kind: 'transform',
          config: {
            mapping: {
              vendorId: '{{input.vendorId}}',
              amount: '{{input.amount}}',
              currency: '{{input.currency}}',
              country: '{{input.country}}'
            }
          },
          inputContract: {
            type: 'object',
            properties: {
              mapping: {
                type: 'object',
                required: true,
                properties: {
                  vendorId: { type: 'string', required: true, min: 2 },
                  amount: { type: 'number', required: true, min: 1 },
                  currency: { type: 'string', required: true, enum: ['USD', 'EUR', 'GBP', 'CAD'] },
                  country: { type: 'string', required: true, min: 2 }
                }
              }
            }
          }
        },
        {
          id: 'score_fraud_risk',
          name: 'Enrich Fraud Risk Score',
          kind: 'http_request',
          config: {
            url: 'sim://risk-engine/score',
            method: 'POST',
            body: {
              vendorId: '{{steps.validate_request.output.vendorId}}',
              amount: '{{steps.validate_request.output.amount}}'
            }
          },
          retry: {
            maxAttempts: 3,
            initialDelayMs: 25,
            backoffFactor: 2
          },
          outputContract: {
            type: 'object',
            properties: {
              score: { type: 'number', required: true, min: 0, max: 100 },
              tier: { type: 'string', required: true, enum: ['low', 'medium', 'high'] }
            }
          }
        },
        {
          id: 'check_sanctions',
          name: 'Run Sanctions Screening',
          kind: 'http_request',
          config: {
            url: 'sim://compliance/check',
            method: 'POST',
            body: {
              vendorId: '{{steps.validate_request.output.vendorId}}',
              country: '{{steps.validate_request.output.country}}'
            }
          }
        },
        {
          id: 'evaluate_threshold',
          name: 'Evaluate Dual-Control Gate',
          kind: 'condition',
          config: {
            expression:
              '{{steps.score_fraud_risk.output.score}} >= 70 || {{input.amount}} >= 10000',
            trueBranch: 'manual_review',
            falseBranch: 'auto_settle'
          }
        },
        {
          id: 'finance_approval',
          name: 'Treasury Lead Approval',
          kind: 'human_approval',
          config: {
            prompt:
              'Authorize payout of {{input.amount}} {{input.currency}} to {{input.vendorId}} (risk score {{steps.score_fraud_risk.output.score}}).',
            approverRole: 'treasury_lead',
            timeoutSeconds: 86400,
            metadata: {
              vendorId: '{{input.vendorId}}',
              amount: '{{input.amount}}',
              riskScore: '{{steps.score_fraud_risk.output.score}}',
              sanctionsClear: '{{steps.check_sanctions.output.sanctionsClear}}'
            }
          }
        },
        {
          id: 'execute_settlement',
          name: 'Execute Wire Settlement',
          kind: 'http_request',
          config: {
            url: 'sim://payouts/execute',
            method: 'POST',
            body: {
              vendorId: '{{input.vendorId}}',
              amount: '{{input.amount}}',
              approvedBy: '{{steps.finance_approval.output.actor}}'
            }
          }
        },
        {
          id: 'auto_disburse',
          name: 'Auto-Disburse Standard Payout',
          kind: 'http_request',
          config: {
            url: 'sim://payouts/execute',
            method: 'POST',
            body: {
              vendorId: '{{input.vendorId}}',
              amount: '{{input.amount}}',
              mode: 'automated'
            }
          }
        },
        {
          id: 'emit_audit_hook',
          name: 'Emit Settlement Audit Webhook',
          kind: 'webhook_emit',
          config: {
            url: 'sim://webhooks/audit',
            eventType: 'payout.settled',
            secret: 'whsec_flowcanvas_demo_key',
            payload: {
              vendorId: '{{input.vendorId}}',
              amount: '{{input.amount}}',
              riskTier: '{{steps.score_fraud_risk.output.tier}}'
            }
          }
        }
      ],
      edges: [
        { id: 'e1', from: 'validate_request', to: 'score_fraud_risk' },
        { id: 'e2', from: 'validate_request', to: 'check_sanctions' },
        { id: 'e3', from: 'score_fraud_risk', to: 'evaluate_threshold' },
        { id: 'e4', from: 'check_sanctions', to: 'evaluate_threshold' },
        {
          id: 'e5',
          from: 'evaluate_threshold',
          to: 'finance_approval',
          when: '{{steps.evaluate_threshold.output.passed}} == true',
          label: 'High Value / Risk'
        },
        {
          id: 'e6',
          from: 'evaluate_threshold',
          to: 'auto_disburse',
          when: '{{steps.evaluate_threshold.output.passed}} == false',
          label: 'Low Risk'
        },
        { id: 'e7', from: 'finance_approval', to: 'execute_settlement' },
        { id: 'e8', from: 'execute_settlement', to: 'emit_audit_hook' },
        { id: 'e9', from: 'auto_disburse', to: 'emit_audit_hook' }
      ]
    },
    {
      id: 'wf_config_rollout',
      name: 'Production Config Rollout Gate',
      version: 1,
      description:
        'Validates cluster canary health, enforces SRE lead sign-off, applies global runtime configuration, and notifies deployment audit stream.',
      entryStepId: 'prepare_manifest',
      createdAt: now,
      updatedAt: now,
      steps: [
        {
          id: 'prepare_manifest',
          name: 'Build Config Manifest',
          kind: 'transform',
          config: {
            mapping: {
              service: '{{input.service}}',
              revision: '{{input.revision}}',
              region: '{{input.region}}'
            }
          }
        },
        {
          id: 'preflight_canary',
          name: 'Verify Canary Error Budget',
          kind: 'http_request',
          config: {
            url: 'sim://telemetry/canary-check',
            method: 'POST',
            body: {
              service: '{{steps.prepare_manifest.output.service}}',
              revision: '{{steps.prepare_manifest.output.revision}}'
            }
          }
        },
        {
          id: 'sre_approval',
          name: 'Release Captain Sign-Off',
          kind: 'human_approval',
          config: {
            prompt:
              'Promote {{input.service}} revision {{input.revision}} to production ({{input.region}})?',
            approverRole: 'release_captain',
            timeoutSeconds: 43200
          }
        },
        {
          id: 'apply_rollout',
          name: 'Promote Cluster Config',
          kind: 'http_request',
          config: {
            url: 'sim://control-plane/apply',
            method: 'POST',
            body: {
              service: '{{input.service}}',
              revision: '{{input.revision}}',
              approver: '{{steps.sre_approval.output.actor}}'
            }
          }
        },
        {
          id: 'notify_deploy',
          name: 'Publish Release Event',
          kind: 'webhook_emit',
          config: {
            url: 'sim://webhooks/releases',
            eventType: 'config.promoted',
            payload: {
              service: '{{input.service}}',
              revision: '{{input.revision}}'
            }
          }
        }
      ],
      edges: [
        { id: 'c1', from: 'prepare_manifest', to: 'preflight_canary' },
        { id: 'c2', from: 'preflight_canary', to: 'sre_approval' },
        { id: 'c3', from: 'sre_approval', to: 'apply_rollout' },
        { id: 'c4', from: 'apply_rollout', to: 'notify_deploy' }
      ]
    },
    {
      id: 'wf_settlement_recon',
      name: 'Merchant Settlement Reconciliation',
      version: 1,
      description:
        'Aggregates clearing totals against ledger entries and routes mismatches to exception handling.',
      entryStepId: 'load_batch',
      createdAt: now,
      updatedAt: now,
      steps: [
        {
          id: 'load_batch',
          name: 'Normalize Settlement Batch',
          kind: 'transform',
          config: {
            mapping: {
              batchId: '{{input.batchId}}',
              expectedAmount: '{{input.expectedAmount}}'
            }
          }
        },
        {
          id: 'fetch_clearing_totals',
          name: 'Fetch Clearing Totals',
          kind: 'http_request',
          config: {
            url: 'sim://clearing/totals',
            method: 'POST',
            body: {
              batchId: '{{steps.load_batch.output.batchId}}'
            }
          }
        },
        {
          id: 'post_ledger',
          name: 'Emit Reconciliation Notice',
          kind: 'webhook_emit',
          config: {
            url: 'sim://webhooks/recon',
            eventType: 'settlement.reconciled',
            payload: {
              batchId: '{{input.batchId}}',
              expectedAmount: '{{input.expectedAmount}}'
            }
          }
        }
      ],
      edges: [
        { id: 'r1', from: 'load_batch', to: 'fetch_clearing_totals' },
        { id: 'r2', from: 'fetch_clearing_totals', to: 'post_ledger' }
      ]
    }
  ];
}

export async function seedDatabase(
  store: WorkflowStore,
  runner: WorkflowRunner
): Promise<void> {
  if (store.listWorkflows().length > 0) return;

  const workflows = buildSeedWorkflows();
  for (const wf of workflows) {
    store.saveWorkflow(wf);
  }

  await runner.startRun('wf_payout_auth', {
    vendorId: 'vnd_meridian_freight',
    amount: 18500,
    currency: 'USD',
    country: 'US'
  });

  await runner.startRun('wf_payout_auth', {
    vendorId: 'vnd_harbor_cloud',
    amount: 1400,
    currency: 'USD',
    country: 'CA'
  });
}
