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

  it('renders StepInspector, ApprovalModal, RunLogStream, ReplayDiffPanel, and StatusBadge', () => {
    const wf = buildSeedWorkflows('2025-10-01T00:00:00.000Z')[0];
    const approval: ApprovalRequest = {
      id: 'apr_1',
      runId: 'run_1',
      stepId: 'finance_approval',
      workflowId: wf.id,
      prompt: 'Authorize $18,500 payout to Meridian Freight',
      approverRole: 'treasury_lead',
      status: 'pending',
      createdAt: '2025-10-01T00:00:00.000Z',
      expiresAt: '2025-10-02T00:00:00.000Z'
    };

    const report: ReplayReport = {
      baselineRunId: 'run_1',
      replayRunId: 'run_2',
      workflowId: wf.id,
      matched: false,
      createdAt: '2025-10-01T00:05:00.000Z',
      entries: [
        {
          stepId: 'validate_request',
          stepName: 'Validate Payout Payload',
          statusChanged: false,
          baselineStatus: 'succeeded',
          replayStatus: 'succeeded',
          diffKind: 'changed',
          changedFields: ['amount']
        }
      ]
    };

    const inspectorHtml = ReactDOMServer.renderToString(
      <StepInspector
        step={wf.steps[0]}
        execution={{
          id: 'ex_1',
          runId: 'run_1',
          stepId: 'validate_request',
          stepName: 'Validate Payout Payload',
          kind: 'transform',
          status: 'succeeded',
          attempt: 1,
          output: { amount: 18500 }
        }}
      />
    );
    expect(inspectorHtml).toContain('Validate Payout Payload');
    expect(inspectorHtml).toContain('18500');

    const modalHtml = ReactDOMServer.renderToString(
      <ApprovalModal
        approval={approval}
        open={true}
        onClose={() => {}}
        onSubmit={() => {}}
      />
    );
    expect(modalHtml).toContain('<dialog');
    expect(modalHtml).toContain('Approve &amp; Resume');
    expect(modalHtml).toContain('treasury_lead');

    const logHtml = ReactDOMServer.renderToString(
      <RunLogStream
        streaming={true}
        events={[
          {
            id: 1,
            runId: 'run_1',
            type: 'approval_required',
            stepId: 'finance_approval',
            timestamp: '2025-10-01T00:00:00.000Z',
            payload: { approverRole: 'treasury_lead' }
          }
        ]}
      />
    );
    expect(logHtml).toContain('SSE LIVE');
    expect(logHtml).toContain('approval_required');

    const replayHtml = ReactDOMServer.renderToString(
      <ReplayDiffPanel
        runId="run_1"
        report={report}
        onReplay={() => {}}
      />
    );
    expect(replayHtml).toContain('Deterministic Fixture Replay');
    expect(replayHtml).toContain('amount');

    const badgeHtml = ReactDOMServer.renderToString(
      <StatusBadge status="waiting_approval" />
    );
    expect(badgeHtml).toContain('badge-waiting_approval');
  });

  it('renders conditional edge labels in DagCanvas and empty state in StepInspector', () => {
    const wf = buildSeedWorkflows('2025-10-01T00:00:00.000Z')[0];
    const canvasHtml = ReactDOMServer.renderToString(
      <DagCanvas steps={wf.steps} edges={wf.edges} entryStepId={wf.entryStepId} />
    );
    expect(canvasHtml).toContain('High Value / Risk');
    expect(canvasHtml).toContain('Low Risk');

    const emptyInspectorHtml = ReactDOMServer.renderToString(<StepInspector />);
    expect(emptyInspectorHtml).toContain('Select a node on the canvas');
  });
});
