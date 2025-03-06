import { describe, expect, it } from 'vitest';
import {
  DagValidationError,
  compileDag,
  computeDagLayout
} from '../src/engine/dag';
import { EdgeDef, StepDef } from '../src/shared/types';

function makeStep(id: string, kind: StepDef['kind'] = 'transform'): StepDef {
  return { id, name: `Step ${id}`, kind, config: {} };
}

describe('DAG compiler and layout', () => {
  it('compiles parallel fan-out and multi-parent join barriers with accurate ranks', () => {
    const steps: StepDef[] = [
      makeStep('ingest'),
      makeStep('score_fraud', 'http_request'),
      makeStep('check_sanctions', 'http_request'),
      makeStep('join_risk', 'condition'),
      makeStep('notify', 'webhook_emit')
    ];
    const edges: EdgeDef[] = [
      { id: 'e1', from: 'ingest', to: 'score_fraud' },
      { id: 'e2', from: 'ingest', to: 'check_sanctions' },
      { id: 'e3', from: 'score_fraud', to: 'join_risk' },
      { id: 'e4', from: 'check_sanctions', to: 'join_risk' },
      { id: 'e5', from: 'join_risk', to: 'notify' }
    ];

    const compiled = compileDag(steps, edges, 'ingest');
    expect(compiled.entrySteps).toEqual(['ingest']);
    expect(compiled.ranks.get('ingest')).toBe(0);
    expect(compiled.ranks.get('score_fraud')).toBe(1);
    expect(compiled.ranks.get('check_sanctions')).toBe(1);
    expect(compiled.ranks.get('join_risk')).toBe(2);
    expect(compiled.ranks.get('notify')).toBe(3);
    expect(compiled.topoOrder.indexOf('score_fraud')).toBeLessThan(
      compiled.topoOrder.indexOf('join_risk')
    );
    expect(compiled.topoOrder.indexOf('check_sanctions')).toBeLessThan(
      compiled.topoOrder.indexOf('join_risk')
    );
  });

  it('rejects self-loops with SELF_LOOP error', () => {
    const steps = [makeStep('validate')];
    const edges: EdgeDef[] = [{ id: 'e1', from: 'validate', to: 'validate' }];

    expect(() => compileDag(steps, edges)).toThrowError(DagValidationError);
    try {
      compileDag(steps, edges);
    } catch (err) {
      expect((err as DagValidationError).code).toBe('SELF_LOOP');
    }
  });

  it('rejects multi-node cycles using Tarjan SCC detection', () => {
    const steps = [
      makeStep('start'),
      makeStep('enrich'),
      makeStep('evaluate'),
      makeStep('loop_back')
    ];
    const edges: EdgeDef[] = [
      { id: 'e1', from: 'start', to: 'enrich' },
      { id: 'e2', from: 'enrich', to: 'evaluate' },
      { id: 'e3', from: 'evaluate', to: 'loop_back' },
      { id: 'e4', from: 'loop_back', to: 'enrich' }
    ];

    try {
      compileDag(steps, edges);
      expect.unreachable('Expected cycle error');
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      const dagErr = err as DagValidationError;
      expect(dagErr.code).toBe('CYCLE_DETECTED');
      expect(dagErr.details).toContain('enrich');
      expect(dagErr.details).toContain('evaluate');
      expect(dagErr.details).toContain('loop_back');
    }
  });

  it('rejects unreachable nodes from entry step or disconnected components', () => {
    const steps = [
      makeStep('start'),
      makeStep('settle'),
      makeStep('orphan_hook')
    ];
    const edges: EdgeDef[] = [{ id: 'e1', from: 'start', to: 'settle' }];

    try {
      compileDag(steps, edges, 'start');
      expect.unreachable('Expected unreachable node error');
    } catch (err) {
      expect(err).toBeInstanceOf(DagValidationError);
      const dagErr = err as DagValidationError;
      expect(dagErr.code).toBe('UNREACHABLE_NODES');
      expect(dagErr.details).toEqual(['orphan_hook']);
    }

    expect(() => compileDag(steps, edges)).toThrowError(DagValidationError);
  });

  it('computes cubic Bezier SVG paths and balanced column layout', () => {
    const steps = [
      makeStep('ingest'),
      makeStep('branch_a'),
      makeStep('branch_b'),
      makeStep('finalize')
    ];
    const edges: EdgeDef[] = [
      { id: 'e1', from: 'ingest', to: 'branch_a' },
      { id: 'e2', from: 'ingest', to: 'branch_b' },
      { id: 'e3', from: 'branch_a', to: 'finalize' },
      { id: 'e4', from: 'branch_b', to: 'finalize' }
    ];

    const layout = computeDagLayout(steps, edges);
    expect(layout.nodes).toHaveLength(4);
    expect(layout.edges).toHaveLength(4);
    for (const edge of layout.edges) {
      expect(edge.path).toMatch(/^M \d+(?:\.\d+)? \d+(?:\.\d+)? C /);
    }
    const nodeA = layout.nodes.find((n) => n.stepId === 'branch_a')!;
    const nodeB = layout.nodes.find((n) => n.stepId === 'branch_b')!;
    expect(nodeA.x).toBe(nodeB.x);
    expect(nodeA.y).not.toBe(nodeB.y);
  });

  it('rejects duplicate step ids and unknown edge references', () => {
    expect(() =>
      compileDag([makeStep('dup'), makeStep('dup')], [])
    ).toThrowError(DagValidationError);

    expect(() =>
      compileDag(
        [makeStep('start')],
        [{ id: 'e1', from: 'start', to: 'missing_node' }]
      )
    ).toThrowError(DagValidationError);
  });

  it('allows multi-root parallel fan-in graphs when connected', () => {
    const steps = [makeStep('root_a'), makeStep('root_b'), makeStep('join')];
    const edges: EdgeDef[] = [
      { id: 'e1', from: 'root_a', to: 'join' },
      { id: 'e2', from: 'root_b', to: 'join' }
    ];
    const compiled = compileDag(steps, edges);
    expect(compiled.entrySteps).toEqual(['root_a', 'root_b']);
    expect(compiled.ranks.get('join')).toBe(1);
  });
});
