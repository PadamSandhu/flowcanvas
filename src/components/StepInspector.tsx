import { StepDef, StepExecution } from '../shared/types';
import { StatusBadge } from './StatusBadge';

export interface StepInspectorProps {
  step?: StepDef;
  execution?: StepExecution;
}

export function StepInspector({ step, execution }: StepInspectorProps) {
  if (!step) {
    return (
      <aside className="card">
        <div className="card-header">
          <h2 className="card-title">Step Inspector</h2>
        </div>
        <p className="muted" style={{ margin: 0, fontSize: '0.88rem' }}>
          Select a node on the canvas to inspect its configuration, schema
          contracts, and execution payload.
        </p>
      </aside>
    );
  }

  return (
    <aside className="card" aria-label={`Step inspector for ${step.name}`}>
      <div className="card-header">
        <div>
          <h2 className="card-title">{step.name}</h2>
          <div className="mono muted" style={{ fontSize: '0.78rem' }}>
            {step.id} · {step.kind}
          </div>
        </div>
        {execution && <StatusBadge status={execution.status} />}
      </div>

      {execution && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: '1fr 1fr',
            gap: '0.5rem',
            marginBottom: '0.9rem',
            fontSize: '0.82rem'
          }}
        >
          <div>
            <span className="muted">Attempt: </span>
            <span className="mono">{execution.attempt}</span>
          </div>
          <div>
            <span className="muted">Duration: </span>
            <span className="mono">
              {typeof execution.durationMs === 'number'
                ? `${execution.durationMs}ms`
                : 'pending'}
            </span>
          </div>
        </div>
      )}

      {execution?.error && (
        <div className="error-banner">{execution.error}</div>
      )}

      <div className="field">
        <label>Configuration</label>
        <pre className="code-block">
          {JSON.stringify(step.config, null, 2)}
        </pre>
      </div>

      {execution?.input !== undefined && (
        <div className="field">
          <label>Resolved Input</label>
          <pre className="code-block">
            {JSON.stringify(execution.input, null, 2)}
          </pre>
        </div>
      )}

      {execution?.output !== undefined && (
        <div className="field">
          <label>Step Output</label>
          <pre className="code-block">
            {JSON.stringify(execution.output, null, 2)}
          </pre>
        </div>
      )}

      {(step.inputContract || step.outputContract) && (
        <div className="field">
          <label>Zod Contracts</label>
          <pre className="code-block">
            {JSON.stringify(
              {
                inputContract: step.inputContract ?? null,
                outputContract: step.outputContract ?? null
              },
              null,
              2
            )}
          </pre>
        </div>
      )}
    </aside>
  );
}
