'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { ApprovalModal } from '../../components/ApprovalModal';
import { StatusBadge } from '../../components/StatusBadge';
import { fetchApprovals, submitApprovalDecision } from '../../lib/api';
import { ApprovalRequest } from '../../shared/types';

export default function ApprovalsPage() {
  const [approvals, setApprovals] = useState<ApprovalRequest[]>([]);
  const [selected, setSelected] = useState<ApprovalRequest | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadApprovals = useCallback(async () => {
    try {
      const res = await fetchApprovals();
      setApprovals(res.approvals);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadApprovals();
  }, [loadApprovals]);

  const handleDecision = async (decision: {
    decision: 'approve' | 'reject';
    actor: string;
    comment?: string;
  }) => {
    if (!selected) return;
    setSubmitting(true);
    setError(null);
    try {
      await submitApprovalDecision(selected.runId, selected.stepId, decision);
      setSelected(null);
      await loadApprovals();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Human Approval Gates</h1>
          <p className="page-subtitle">
            Review paused workflow checkpoints and authorize or reject downstream
            branch execution.
          </p>
        </div>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <section className="card">
        <table className="data-table">
          <thead>
            <tr>
              <th>Run / Step</th>
              <th>Role</th>
              <th>Prompt</th>
              <th>Status</th>
              <th>Expires</th>
              <th>Action</th>
            </tr>
          </thead>
          <tbody>
            {approvals.map((apr) => (
              <tr key={apr.id}>
                <td>
                  <Link
                    href={`/runs/${apr.runId}`}
                    className="mono"
                    style={{ color: 'var(--accent)' }}
                  >
                    {apr.runId}
                  </Link>
                  <div className="mono muted" style={{ fontSize: '0.76rem' }}>
                    {apr.stepId}
                  </div>
                </td>
                <td className="mono">{apr.approverRole}</td>
                <td>{apr.prompt}</td>
                <td>
                  <StatusBadge status={apr.status} />
                </td>
                <td className="mono muted" style={{ fontSize: '0.78rem' }}>
                  {apr.expiresAt}
                </td>
                <td>
                  {apr.status === 'pending' ? (
                    <button
                      type="button"
                      className="btn btn-primary"
                      onClick={() => setSelected(apr)}
                    >
                      Decide
                    </button>
                  ) : (
                    <span className="mono muted" style={{ fontSize: '0.78rem' }}>
                      {apr.actor ?? 'resolved'}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <ApprovalModal
        approval={selected}
        open={Boolean(selected)}
        submitting={submitting}
        error={error}
        onClose={() => setSelected(null)}
        onSubmit={handleDecision}
      />
    </div>
  );
}
