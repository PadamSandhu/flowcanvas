import ReactDOMServer from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ApprovalModal } from '../src/components/ApprovalModal';
import { DagCanvas } from '../src/components/DagCanvas';
import { ReplayDiffPanel } from '../src/components/ReplayDiffPanel';
import { RunLogStream } from '../src/components/RunLogStream';
import { StatusBadge } from '../src/components/StatusBadge';
import { StepInspector } from '../src/components/StepInspector';
import { buildSeedWorkflows } from '../src/server/seed-data';
import { ApprovalRequest, ReplayReport, StepExecution } from '../src/shared/types';

describe('Studio UI SSR rendering', () => {
  it('renders DagCanvas SVG cubic Bezier edges and live step status badges', () => {
    const wf = buildSeedWorkflows('2025-10-01T00:00:00.000Z')[0];
    const executions: StepExecution[] = [
      {
        id: 'ex_1',
        runId: 'run_1',
        stepId: 'validate_request',
        stepName: 'Validate Payout Payload',
        kind: 'transform',
        status: 'succeeded',
        attempt: 1
      },
      {
        id: 'ex_2',
        runId: 'run_1',
        stepId: 'finance_approval',
        stepName: 'Treasury Lead Approval',
        kind: 'human_approval',
        status: 'waiting_approval',
        attempt: 1
      }
    ];

    const html = ReactDOMServer.renderToString(
      <DagCanvas
        steps={wf.steps}
        edges={wf.edges}
        entryStepId={wf.entryStepId}
        executions={executions}
        selectedStepId="finance_approval"
      />
    );

    expect(html).toContain('<svg');
    expect(html).toContain('<path');
    expect(html).toContain('Treasury Lead Approval');
    expect(html).toContain('waiting approval');
    expect(html).toContain('dag-node-selected');
  });

});
