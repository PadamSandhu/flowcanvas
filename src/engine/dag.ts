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

function findCycleNodesTarjan(
  nodes: string[],
  children: Map<string, EdgeDef[]>
): string[] {
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const cycleNodes: string[] = [];

  function strongConnect(v: string): void {
    indices.set(v, index);
    lowlink.set(v, index);
    index += 1;
    stack.push(v);
    onStack.add(v);

    for (const edge of children.get(v) ?? []) {
      const w = edge.to;
      if (!indices.has(w)) {
        strongConnect(w);
        lowlink.set(v, Math.min(lowlink.get(v)!, lowlink.get(w)!));
      } else if (onStack.has(w)) {
        lowlink.set(v, Math.min(lowlink.get(v)!, indices.get(w)!));
      }
    }

    if (lowlink.get(v) === indices.get(v)) {
      const scc: string[] = [];
      while (stack.length > 0) {
        const w = stack.pop()!;
        onStack.delete(w);
        scc.push(w);
        if (w === v) break;
      }
      if (scc.length > 1) {
        cycleNodes.push(...scc);
      }
    }
  }

  for (const node of nodes) {
    if (!indices.has(node)) {
      strongConnect(node);
    }
  }

  return cycleNodes;
}

function findWeaklyConnectedComponents(
  stepIds: string[],
  parents: Map<string, EdgeDef[]>,
  children: Map<string, EdgeDef[]>
): string[][] {
  const visited = new Set<string>();
  const components: string[][] = [];

  for (const id of stepIds) {
    if (visited.has(id)) continue;
    const comp: string[] = [];
    const queue = [id];
    visited.add(id);

    while (queue.length > 0) {
      const curr = queue.shift()!;
      comp.push(curr);
      const neighbors = [
        ...(children.get(curr) ?? []).map((e) => e.to),
        ...(parents.get(curr) ?? []).map((e) => e.from)
      ];
      for (const next of neighbors) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    components.push(comp);
  }

  return components;
}

export function compileDag(
  steps: StepDef[],
  edges: EdgeDef[],
  entryStepId?: string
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
      throw new DagValidationError(
        'DUPLICATE_STEP',
        `Duplicate step id "${step.id}"`,
        [step.id]
      );
    }
    stepMap.set(step.id, step);
    parents.set(step.id, []);
    children.set(step.id, []);
    inDegree.set(step.id, 0);
  }

  const seenEdgeIds = new Set<string>();
  for (const edge of edges) {
    if (seenEdgeIds.has(edge.id)) {
      throw new DagValidationError(
        'DUPLICATE_EDGE',
        `Duplicate edge id "${edge.id}"`,
        [edge.id]
      );
    }
    seenEdgeIds.add(edge.id);

    if (!stepMap.has(edge.from)) {
      throw new DagValidationError(
        'UNKNOWN_NODE',
        `Edge "${edge.id}" references unknown source step "${edge.from}"`,
        [edge.from]
      );
    }
    if (!stepMap.has(edge.to)) {
      throw new DagValidationError(
        'UNKNOWN_NODE',
        `Edge "${edge.id}" references unknown target step "${edge.to}"`,
        [edge.to]
      );
    }
    if (edge.from === edge.to) {
      throw new DagValidationError(
        'SELF_LOOP',
        `Edge "${edge.id}" creates a self-loop on "${edge.from}"`,
        [edge.from]
      );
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
    const currentRank = ranks.get(current) ?? 0;

    for (const edge of children.get(current) ?? []) {
      const next = edge.to;
      const candidateRank = currentRank + 1;
      if ((ranks.get(next) ?? 0) < candidateRank) {
        ranks.set(next, candidateRank);
      }
      const nextDegree = (inDegree.get(next) ?? 0) - 1;
      inDegree.set(next, nextDegree);
      if (nextDegree === 0) {
        queue.push(next);
      }
    }
  }

  if (topoOrder.length < steps.length) {
    const remaining = steps.map((s) => s.id).filter((id) => !topoOrder.includes(id));
    const cycleNodes = findCycleNodesTarjan(remaining, children);
    const details = cycleNodes.length > 0 ? cycleNodes : remaining;
    throw new DagValidationError(
      'CYCLE_DETECTED',
      `Workflow graph contains a cycle involving: ${details.join(', ')}`,
      details
    );
  }

  if (entryStepId) {
    if (!stepMap.has(entryStepId)) {
      throw new DagValidationError(
        'UNKNOWN_NODE',
        `Entry step "${entryStepId}" does not exist`,
        [entryStepId]
      );
    }
    const reachable = new Set<string>([entryStepId]);
    const bfs = [entryStepId];
    while (bfs.length > 0) {
      const curr = bfs.shift()!;
      for (const edge of children.get(curr) ?? []) {
        if (!reachable.has(edge.to)) {
          reachable.add(edge.to);
          bfs.push(edge.to);
        }
      }
    }
    const unreachable = steps.map((s) => s.id).filter((id) => !reachable.has(id));
    if (unreachable.length > 0) {
      throw new DagValidationError(
        'UNREACHABLE_NODES',
        `Steps unreachable from entry "${entryStepId}": ${unreachable.join(', ')}`,
        unreachable
      );
    }
  } else {
    const components = findWeaklyConnectedComponents(
      steps.map((s) => s.id),
      parents,
      children
    );
    if (components.length > 1) {
      components.sort((a, b) => b.length - a.length);
      const unreachable = components.slice(1).flat();
      throw new DagValidationError(
        'UNREACHABLE_NODES',
        `Workflow contains disconnected unreachable steps: ${unreachable.join(', ')}`,
        unreachable
      );
    }
  }

  const maxRank = Math.max(...Array.from(ranks.values()));
  const layers: string[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const stepId of topoOrder) {
    const r = ranks.get(stepId) ?? 0;
    layers[r].push(stepId);
  }

  return {
    stepMap,
    parents,
    children,
    topoOrder,
    ranks,
    layers,
    entrySteps
  };
}

const NODE_WIDTH = 224;
const NODE_HEIGHT = 84;
const COL_GAP = 88;
const ROW_GAP = 36;
const PAD_X = 36;
const PAD_Y = 36;

export function computeDagLayout(
  steps: StepDef[],
  edges: EdgeDef[],
  entryStepId?: string
): DagLayout {
  const compiled = compileDag(steps, edges, entryStepId);
  const rowIndex = new Map<string, number>();

  for (let r = 0; r < compiled.layers.length; r += 1) {
    const layer = [...compiled.layers[r]];
    if (r > 0) {
      layer.sort((a, b) => {
        const parentsA = compiled.parents.get(a) ?? [];
        const parentsB = compiled.parents.get(b) ?? [];
        const avgA =
          parentsA.length > 0
            ? parentsA.reduce((acc, e) => acc + (rowIndex.get(e.from) ?? 0), 0) / parentsA.length
            : 0;
        const avgB =
          parentsB.length > 0
            ? parentsB.reduce((acc, e) => acc + (rowIndex.get(e.from) ?? 0), 0) / parentsB.length
            : 0;
        if (avgA !== avgB) return avgA - avgB;
        return a.localeCompare(b);
      });
    }
    compiled.layers[r] = layer;
    layer.forEach((stepId, idx) => rowIndex.set(stepId, idx));
  }

  const maxRows = Math.max(...compiled.layers.map((l) => l.length), 1);
  const totalHeight = PAD_Y * 2 + maxRows * NODE_HEIGHT + Math.max(0, maxRows - 1) * ROW_GAP;
  const totalWidth =
    PAD_X * 2 +
    compiled.layers.length * NODE_WIDTH +
    Math.max(0, compiled.layers.length - 1) * COL_GAP;

  const nodeLayouts = new Map<string, DagNodeLayout>();
  const nodes: DagNodeLayout[] = [];

  for (let r = 0; r < compiled.layers.length; r += 1) {
    const layer = compiled.layers[r];
    const layerHeight = layer.length * NODE_HEIGHT + Math.max(0, layer.length - 1) * ROW_GAP;
    const offsetY = (totalHeight - layerHeight) / 2;
    const x = PAD_X + r * (NODE_WIDTH + COL_GAP);

    for (let row = 0; row < layer.length; row += 1) {
      const stepId = layer[row];
      const step = compiled.stepMap.get(stepId)!;
      const y = offsetY + row * (NODE_HEIGHT + ROW_GAP);
      const layout: DagNodeLayout = {
        stepId,
        name: step.name,
        kind: step.kind,
        rank: r,
        row,
        x,
        y,
        width: NODE_WIDTH,
        height: NODE_HEIGHT
      };
      nodeLayouts.set(stepId, layout);
      nodes.push(layout);
    }
  }

  const edgeLayouts: DagEdgeLayout[] = edges.map((edge) => {
    const fromNode = nodeLayouts.get(edge.from)!;
    const toNode = nodeLayouts.get(edge.to)!;
    const x1 = fromNode.x + fromNode.width;
    const y1 = fromNode.y + fromNode.height / 2;
    const x2 = toNode.x;
    const y2 = toNode.y + toNode.height / 2;
    const dx = Math.max(40, (x2 - x1) * 0.5);
    const path = `M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}`;
    return {
      id: edge.id,
      from: edge.from,
      to: edge.to,
      when: edge.when,
      label: edge.label,
      path,
      labelX: (x1 + x2) / 2,
      labelY: (y1 + y2) / 2 - 8
    };
  });

  return {
    width: totalWidth,
    height: totalHeight,
    nodes,
    edges: edgeLayouts
  };
}
