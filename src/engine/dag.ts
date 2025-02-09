import {
  DagEdgeLayout,
  DagLayout,
  DagNodeLayout,
  EdgeDef,
  StepDef
} from '../shared/types';

export type DagErrorCode =
  | 'EMPTY_GRAPH'
  | 'DUPLICATE_STEP'
  | 'DUPLICATE_EDGE'
  | 'UNKNOWN_NODE'
  | 'SELF_LOOP'
  | 'CYCLE_DETECTED'
  | 'UNREACHABLE_NODES';

export class DagValidationError extends Error {
  readonly code: DagErrorCode;
  readonly details: string[];

  constructor(code: DagErrorCode, message: string, details: string[] = []) {
    super(message);
    this.name = 'DagValidationError';
    this.code = code;
    this.details = details;
  }
}

export interface CompiledDag {
  stepMap: Map<string, StepDef>;
  parents: Map<string, EdgeDef[]>;
  children: Map<string, EdgeDef[]>;
  topoOrder: string[];
  ranks: Map<string, number>;
  layers: string[][];
  entrySteps: string[];
}

export function compileDag(
  steps: StepDef[],
  edges: EdgeDef[]
): CompiledDag {
  if (steps.length === 0) {
    throw new DagValidationError('EMPTY_GRAPH', 'Workflow must contain at least one step');
  }
  const stepMap = new Map<string, StepDef>();
  const parents = new Map<string, EdgeDef[]>();
  const children = new Map<string, EdgeDef[]>();
  const inDegree = new Map<string, number>();
  for (const step of steps) {
    if (stepMap.has(step.id)) {
      throw new DagValidationError('DUPLICATE_STEP', `Duplicate step id "${step.id}"`, [step.id]);
    }
    stepMap.set(step.id, step);
    parents.set(step.id, []);
    children.set(step.id, []);
    inDegree.set(step.id, 0);
  }
  for (const edge of edges) {
    if (edge.from === edge.to) {
      throw new DagValidationError('SELF_LOOP', `Self-loop on "${edge.from}"`, [edge.from]);
    }
    children.get(edge.from)!.push(edge);
    parents.get(edge.to)!.push(edge);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  const queue: string[] = [];
  const ranks = new Map<string, number>();
  for (const step of steps) {
    if ((inDegree.get(step.id) ?? 0) === 0) {
      queue.push(step.id);
      ranks.set(step.id, 0);
    }
  }
  const entrySteps = [...queue];
  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    topoOrder.push(current);
    const r = ranks.get(current) ?? 0;
    for (const edge of children.get(current) ?? []) {
      ranks.set(edge.to, Math.max(ranks.get(edge.to) ?? 0, r + 1));
      const deg = (inDegree.get(edge.to) ?? 0) - 1;
      inDegree.set(edge.to, deg);
      if (deg === 0) queue.push(edge.to);
    }
  }
  if (topoOrder.length < steps.length) {
    throw new DagValidationError('CYCLE_DETECTED', 'Workflow graph contains a cycle');
  }
  const maxRank = Math.max(...Array.from(ranks.values()));
  const layers: string[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const id of topoOrder) layers[ranks.get(id) ?? 0].push(id);
  return { stepMap, parents, children, topoOrder, ranks, layers, entrySteps };
}
