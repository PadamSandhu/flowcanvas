'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { StatusBadge } from '../components/StatusBadge';
import {
  fetchApprovals,
  fetchRuns,
  fetchWorkflows
} from '../lib/api';
import {
  ApprovalRequest,
  WorkflowDef,
  WorkflowRun
} from '../shared/types';

export default function HomePage() {
  const [workflows, setWorkflows] = useState<WorkflowDef[]>([]);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [pendingApprovals, setPendingApprovals] = useState<ApprovalRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetchWorkflows(),
      fetchRuns(),
      fetchApprovals('pending')
    ])
      .then(([wfRes, runRes, aprRes]) => {
        if (!active) return;
        setWorkflows(wfRes.workflows);
        setRuns(runRes.runs);
        setPendingApprovals(aprRes.approvals);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, []);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">Workflow Control Plane</h1>
          <p className="page-subtitle">
            Inspect acyclic execution graphs, trigger runs, resolve approval
            gates, and diff deterministic fixture replays.
          </p>
        </div>
        <Link href="/approvals" className="btn btn-primary">
          Pending Approvals ({pendingApprovals.length})
        </Link>
      </div>

      {error && <div className="error-banner">{error}</div>}

      {loading ? (
        <div className="card">Loading studio state...</div>
      ) : (
        <div className="grid-2">
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Registered Workflows</h2>
              <span className="mono muted">{workflows.length} total</span>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.8rem' }}>
              {workflows.map((wf) => (
                <div
                  key={wf.id}
                  style={{
                    padding: '0.85rem',
                    borderRadius: '8px',
                    border: '1px solid var(--border)',
                    background: 'var(--bg)'
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.5rem'
                    }}
                  >
                    <Link
                      href={`/workflows/${wf.id}`}
                      style={{ fontWeight: 600, color: 'var(--accent)' }}
                    >
                      {wf.name}
                    </Link>
                    <span className="mono muted" style={{ fontSize: '0.76rem' }}>
                      v{wf.version} · {wf.steps.length} steps
                    </span>
                  </div>
                  <p
                    className="muted"
                    style={{ margin: '0.35rem 0 0.65rem', fontSize: '0.84rem' }}
                  >
                    {wf.description}
                  </p>
                  <Link href={`/workflows/${wf.id}`} className="btn">
                    Open DAG Studio
                  </Link>
                </div>
              ))}
            </div>
          </section>

          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Recent Executions</h2>
              <span className="mono muted">{runs.length} runs</span>
            </div>
            {runs.length === 0 ? (
              <p className="muted" style={{ margin: 0 }}>
                No runs recorded yet.
              </p>
            ) : (
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Run</th>
                    <th>Workflow</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {runs.map((run) => (
                    <tr key={run.id}>
                      <td className="mono">
                        <Link
                          href={`/runs/${run.id}`}
                          style={{ color: 'var(--accent)' }}
                        >
                          {run.id}
                        </Link>
                      </td>
                      <td className="mono muted">{run.workflowId}</td>
                      <td>
                        <StatusBadge status={run.status} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
