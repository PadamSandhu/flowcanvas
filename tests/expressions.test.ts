import { describe, expect, it } from 'vitest';
import {
  ExpressionContext,
  evaluateCondition,
  resolvePath,
  resolveValue
} from '../src/engine/expressions';

const sampleContext: ExpressionContext = {
  input: {
    vendorId: 'vnd_meridian_freight',
    amount: 18500,
    currency: 'USD',
    tags: ['treasury', 'cross-border']
  },
  steps: {
    enrich_risk: {
      status: 'succeeded',
      output: {
        score: 82,
        tier: 'high',
        signals: [{ code: 'velocity_spike' }]
      }
    }
  },
  run: {
    id: 'run_sample_01',
    workflowId: 'wf_payout_auth',
    workflowVersion: 1
  }
};

describe('Expression interpolation and condition predicates', () => {
  it('interpolates nested output references preserving primitive and object types', () => {
    const resolved = resolveValue(
      {
        score: '{{steps.enrich_risk.output.score}}',
        summary:
          'Vendor {{input.vendorId}} scored {{steps.enrich_risk.output.score}} ({{steps.enrich_risk.output.tier}})',
        firstSignal: '{{steps.enrich_risk.output.signals.0.code}}'
      },
      sampleContext
    );

    expect(resolved).toEqual({
      score: 82,
      summary: 'Vendor vnd_meridian_freight scored 82 (high)',
      firstSignal: 'velocity_spike'
    });
  });

  it('blocks prototype traversal paths safely', () => {
    expect(resolvePath(sampleContext, 'input.__proto__.polluted')).toBeUndefined();
    expect(resolvePath(sampleContext, 'steps.constructor')).toBeUndefined();
    expect(resolvePath(sampleContext, 'input.prototype')).toBeUndefined();
  });

  it('evaluates compound boolean and comparison predicates deterministically', () => {
    expect(
      evaluateCondition(
        '{{steps.enrich_risk.output.score}} >= 75 && {{input.currency}} == "USD"',
        sampleContext
      )
    ).toBe(true);

    expect(
      evaluateCondition(
        '{{steps.enrich_risk.output.score}} < 50 || {{input.currency}} == "EUR"',
        sampleContext
      )
    ).toBe(false);

    expect(
      evaluateCondition(
        '{{input.tags}} contains "cross-border" && {{input.currency}} in ["USD", "CAD"]',
        sampleContext
      )
    ).toBe(true);
  });

  it('supports unary negation, inequality, and rejects malformed templates', () => {
    expect(
      evaluateCondition(
        '!({{steps.enrich_risk.output.score}} < 50) && {{input.currency}} != "EUR"',
        sampleContext
      )
    ).toBe(true);

    expect(() =>
      evaluateCondition('{{input.amount >= 10', sampleContext)
    ).toThrow();
  });
});
