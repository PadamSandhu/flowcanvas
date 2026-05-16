'use client';

import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { DagCanvas } from '../../../components/DagCanvas';
import { StatusBadge } from '../../../components/StatusBadge';
import { StepInspector } from '../../../components/StepInspector';
import { fetchWorkflowDetail, triggerWorkflowRun } from '../../../lib/api';
import { WorkflowDef, WorkflowRun } from '../../../shared/types';

export default function WorkflowDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const workflowId = params.id;

  const [workflow, setWorkflow] = useState<WorkflowDef | null>(null);
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [selectedStepId, setSelectedStepId] = useState<string | undefined>();
  const [inputJson, setInputJson] = useState(
    JSON.stringify(
      {
        vendorId: 'vnd_nordic_logistics',
        amount: 14200,
        currency: 'USD',
        country: 'US'
      },
      null,
      2
    )
  );
  const [launching, setLaunching] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!workflowId) return;
    fetchWorkflowDetail(workflowId)
      .then((res) => {
        setWorkflow(res.workflow);
        setRuns(res.runs);
        setSelectedStepId(res.workflow.steps[0]?.id);
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : String(err));
      });
  }, [workflowId]);

  const handleLaunchRun = async () => {
    if (!workflow) return;
    setError(null);
    let parsedInput: Record<string, unknown>;
    try {
      parsedInput = JSON.parse(inputJson) as Record<string, unknown>;
    } catch {
      setError('Run input must be valid JSON');
      return;
    }

    setLaunching(true);
    try {
      const detail = await triggerWorkflowRun(workflow.id, parsedInput);
      router.push(`/runs/${detail.run.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setLaunching(false);
    }
  };

  if (!workflow) {
    return (
      <div className="card">
        {error ? <div className="error-banner">{error}</div> : 'Loading workflow...'}
      </div>
    );
  }

  const selectedStep = workflow.steps.find((s) => s.id === selectedStepId);

  return (
    <div>
      <div className="page-header">
        <div>
          <h1 className="page-title">{workflow.name}</h1>
          <p className="page-subtitle">{workflow.description}</p>
        </div>
        <span className="mono muted">
          {workflow.id} · v{workflow.version}
        </span>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div className="studio-workspace">
        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <DagCanvas
            steps={workflow.steps}
            edges={workflow.edges}
            entryStepId={workflow.entryStepId}
            selectedStepId={selectedStepId}
            onSelectStep={setSelectedStepId}
          />

          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Run History</h2>
              <span className="mono muted">{runs.length} runs</span>
            </div>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Run ID</th>
                  <th>Status</th>
                  <th>Started</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="mono">
                      <Link
                        href={`/runs/${r.id}`}
                        style={{ color: 'var(--accent)' }}
                      >
                        {r.id}
                      </Link>
                    </td>
                    <td>
                      <StatusBadge status={r.status} />
                    </td>
                    <td className="mono muted">{r.startedAt}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: '1.25rem' }}>
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">Trigger Execution</h2>
            </div>
            <div className="field">
              <label htmlFor="workflow-input-json">Initial Payload (JSON)</label>
              <textarea
                id="workflow-input-json"
                className="textarea"
                value={inputJson}
                onChange={(e) => setInputJson(e.target.value)}
              />
            </div>
            <button
              type="button"
              className="btn btn-primary"
              style={{ width: '100%' }}
              disabled={launching}
              onClick={() => void handleLaunchRun()}
            >
              {launching ? 'Starting Run...' : 'Start Workflow Run'}
            </button>
          </section>

          <StepInspector step={selectedStep} />
        </div>
      </div>
    </div>
  );
}
