import { RunEventRecord } from '../shared/types';

export interface RunLogStreamProps {
  events: RunEventRecord[];
  streaming?: boolean;
}

export function RunLogStream({ events, streaming = false }: RunLogStreamProps) {
  return (
    <section className="card" aria-label="Execution event stream">
      <div className="card-header">
        <h2 className="card-title">Execution Log Stream</h2>
        <span className="badge badge-running">
          {streaming ? 'SSE LIVE' : `${events.length} EVENTS`}
        </span>
      </div>

      {events.length === 0 ? (
        <p className="muted" style={{ margin: 0, fontSize: '0.86rem' }}>
          No execution events recorded yet.
        </p>
      ) : (
        <div className="log-list">
          {events.map((evt) => (
            <div key={evt.id} className="log-item">
              <div className="mono muted" style={{ fontSize: '0.74rem' }}>
                #{evt.id}
              </div>
              <div>
                <div
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: '0.5rem'
                  }}
                >
                  <span className="mono" style={{ fontWeight: 600 }}>
                    {evt.type}
                    {evt.stepId ? ` · ${evt.stepId}` : ''}
                  </span>
                  <span className="mono muted" style={{ fontSize: '0.72rem' }}>
                    {evt.timestamp}
                  </span>
                </div>
                <pre
                  className="code-block"
                  style={{ marginTop: '0.35rem', padding: '0.45rem' }}
                >
                  {JSON.stringify(evt.payload)}
                </pre>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
