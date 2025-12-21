'use client';

import clsx from 'clsx';
import { useMemo } from 'react';
import { computeDagLayout } from '../engine/dag';
import {
  EdgeDef,
  StepDef,
  StepExecution,
  StepStatus
} from '../shared/types';
import { StatusBadge } from './StatusBadge';

export interface DagCanvasProps {
  steps: StepDef[];
  edges: EdgeDef[];
  entryStepId?: string;
  executions?: StepExecution[];
  selectedStepId?: string;
  onSelectStep?: (stepId: string) => void;
}

const KIND_LABELS: Record<StepDef['kind'], string> = {
  http_request: 'HTTP',
  transform: 'TRANSFORM',
  condition: 'CONDITION',
  human_approval: 'APPROVAL',
  webhook_emit: 'WEBHOOK'
};

export function DagCanvas({
  steps,
  edges,
  entryStepId,
  executions = [],
  selectedStepId,
  onSelectStep
}: DagCanvasProps) {
  const layout = useMemo(
    () => computeDagLayout(steps, edges, entryStepId),
    [steps, edges, entryStepId]
  );

  const execByStep = useMemo(() => {
    const map = new Map<string, StepExecution>();
    for (const exec of executions) {
      map.set(exec.stepId, exec);
    }
    return map;
  }, [executions]);

  return (
    <div className="dag-viewport" role="region" aria-label="Workflow DAG canvas">
      <div
        className="dag-stage"
        style={{ width: layout.width, height: layout.height }}
      >
        <svg
          className="dag-svg"
          width={layout.width}
          height={layout.height}
          viewBox={`0 0 ${layout.width} ${layout.height}`}
          aria-hidden="true"
        >
          <defs>
            <marker
              id="fc-arrow"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="4"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="#4f6789" />
            </marker>
            <marker
              id="fc-arrow-active"
              markerWidth="8"
              markerHeight="8"
              refX="7"
              refY="4"
              orient="auto"
            >
              <path d="M 0 1 L 7 4 L 0 7 z" fill="#38bdf8" />
            </marker>
          </defs>

          {layout.edges.map((edge) => {
            const targetExec = execByStep.get(edge.to);
            const sourceExec = execByStep.get(edge.from);
            const isActive =
              sourceExec?.status === 'succeeded' &&
              targetExec !== undefined &&
              targetExec.status !== 'skipped';
            const isSkipped = targetExec?.status === 'skipped';

            return (
              <g key={edge.id}>
                <path
                  d={edge.path}
                  fill="none"
                  stroke={isActive ? '#38bdf8' : isSkipped ? '#273449' : '#4f6789'}
                  strokeWidth={isActive ? 2.2 : 1.6}
                  strokeDasharray={edge.when ? '5 4' : undefined}
                  markerEnd={
                    isActive ? 'url(#fc-arrow-active)' : 'url(#fc-arrow)'
                  }
                />
                {(edge.label || edge.when) && (
                  <text
                    x={edge.labelX}
                    y={edge.labelY}
                    textAnchor="middle"
                    fill="#93a4bd"
                    fontSize="11"
                    fontFamily="ui-monospace, monospace"
                  >
                    {edge.label ?? edge.when}
                  </text>
                )}
              </g>
            );
          })}
        </svg>

        {layout.nodes.map((node) => {
          const exec = execByStep.get(node.stepId);
          const status: StepStatus | undefined = exec?.status;
          const isSelected = selectedStepId === node.stepId;

          return (
            <button
              key={node.stepId}
              type="button"
              data-step-id={node.stepId}
              data-rank={node.rank}
              onClick={() => onSelectStep?.(node.stepId)}
              className={clsx(
                'dag-node-btn',
                isSelected && 'dag-node-selected'
              )}
              style={{
                left: node.x,
                top: node.y,
                width: node.width,
                height: node.height
              }}
            >
              <span className="dag-node-title">{node.name}</span>
              <span className="dag-node-meta">
                <span className="dag-node-kind">{KIND_LABELS[node.kind]}</span>
                {status ? (
                  <StatusBadge status={status} />
                ) : (
                  <span className="mono muted" style={{ fontSize: '0.7rem' }}>
                    {node.stepId}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
