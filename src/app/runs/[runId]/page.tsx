'use client';

import { useParams } from 'next/navigation';
import { useCallback, useEffect, useState } from 'react';
import { ApprovalModal } from '../../../components/ApprovalModal';
import { DagCanvas } from '../../../components/DagCanvas';
import { ReplayDiffPanel } from '../../../components/ReplayDiffPanel';
import { RunLogStream } from '../../../components/RunLogStream';
import { StatusBadge } from '../../../components/StatusBadge';
import { StepInspector } from '../../../components/StepInspector';
import {
  fetchRunDetail,
  submitApprovalDecision,
  subscribeRunEvents,
  triggerReplay
} from '../../../lib/api';
import {
  ApprovalRequest,
  ReplayReport,
  RunDetailResponse
} from '../../../shared/types';

export default function RunMonitorPage() {
  const params = useParams<{ runId: string }>();
  const runId = params.runId;

  const [detail, setDetail] = useState<RunDetailResponse | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | undefined>();
  const [activeApproval, setActiveApproval] = useState<ApprovalRequest | null>(
    null
  );
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [approvalError, setApprovalError] = useState<string | null>(null);
  const [replayReport, setReplayReport] = useState<ReplayReport | null>(null);
  const [replaying, setReplaying] = useState(false);
  const [replayError, setReplayError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    if (!runId) return;
    try {
      const next = await fetchRunDetail(runId);
      setDetail(next);
      setSelectedStepId((prev) => prev ?? next.workflow.steps[0]?.id);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, [runId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  useEffect(() => {
    if (!runId || !detail) return;
    const isActive =
      detail.run.status === 'running' ||
      detail.run.status === 'waiting_approval' ||
      detail.run.status === 'queued';
    if (!isActive) return;

    const unsubscribe = subscribeRunEvents(runId, (evt) => {
      setDetail((prev) => {
        if (!prev) return prev;
        const exists = prev.events.some((e) => e.id === evt.id);
        return exists ? prev : { ...prev, events: [...prev.events, evt] };
      });
      void loadDetail();
    });

    return () => {
      unsubscribe();
    };
  }, [runId, detail?.run.status, loadDetail]);

  const handleApprovalSubmit = async (decision: {
    decision: 'approve' | 'reject';
    actor: string;
    comment?: string;
  }) => {
    if (!activeApproval || !detail) return;
    setSubmittingApproval(true);
    setApprovalError(null);
    try {
      const updated = await submitApprovalDecision(
        detail.run.id,
        activeApproval.stepId,
        decision
      );
      setDetail(updated);
      setActiveApproval(null);
    } catch (err) {
      setApprovalError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmittingApproval(false);
    }
  };

  const handleReplay = async (overrideInput?: Record<string, unknown>) => {
    if (!detail) return;
    setReplaying(true);
    setReplayError(null);
    try {
      const result = await triggerReplay(detail.run.id, overrideInput);
      setReplayReport(result.report);
    } catch (err) {
      setReplayError(err instanceof Error ? err.message : String(err));
    } finally {
      setReplaying(false);
    }
  };

  if (!detail) {
    return (
      <div className="card">
        {loadError ? (
          <div className="error-banner">{loadError}</div>
        ) : (
          'Loading run...'
        )}
      </div>
    );
  }

  const pendingApprovals = detail.approvals.filter(
    (a) => a.status === 'pending'
  );
  const selectedStep = detail.workflow.steps.find(
    (s) => s.id === selectedStepId
  );
  const selectedExec = detail.steps.find((s) => s.stepId === selectedStepId);
  const isLive =
    detail.run.status === 'running' ||
    detail.run.status === 'waiting_approval';

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{detail.workflow.name}</h1>
          <p className="page-subtitle mono">
            {detail.run.id} · started {detail.run.startedAt}
          </p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem' }}>
          <StatusBadge status={detail.run.status} />
          {pendingApprovals.map((apr) => (
            <button
              key={apr.id}
              type="button"
              className="btn btn-primary"
              onClick={() => setActiveApproval(apr)}
            >
              Review Gate: {apr.stepId}
            </button>
          ))}
        </div>
      </div>

      {detail.run.error && (
        <div className="error-banner">{detail.run.error}</div>
      )}

      <div className="studio-workspace">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <DagCanvas
            steps={detail.workflow.steps}
            edges={detail.workflow.edges}
            entryStepId={detail.workflow.entryStepId}
            executions={detail.steps}
            selectedStepId={selectedStepId}
            onSelectStep={setSelectedStepId}
          />

          <RunLogStream events={detail.events} streaming={isLive} />

          <ReplayDiffPanel
            runId={detail.run.id}
            report={replayReport}
            replaying={replaying}
            error={replayError}
            onReplay={handleReplay}
          />
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <StepInspector step={selectedStep} execution={selectedExec} />

          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Run Input</h2>
            </div>
            <pre className="code-block">
              {JSON.stringify(detail.run.input, null, 2)}
            </pre>
          </section>
        </div>
      </div>

      <ApprovalModal
        approval={activeApproval}
        open={Boolean(activeApproval)}
        submitting={submittingApproval}
        error={approvalError}
        onClose={() => setActiveApproval(null)}
        onSubmit={handleApprovalSubmit}
      />
    </div>
  );
}
