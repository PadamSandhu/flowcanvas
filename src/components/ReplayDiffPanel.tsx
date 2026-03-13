'use client';

import { useState } from 'react';
import { ReplayReport } from '../shared/types';
import { StatusBadge } from './StatusBadge';

export interface ReplayDiffPanelProps {
  runId: string;
  report: ReplayReport | null;
  replaying?: boolean;
  error?: string | null;
  onReplay: (overrideInput?: Record<string, unknown>) => Promise<void> | void;
}

export function ReplayDiffPanel({
  runId,
  report,
  replaying = false,
  error,
  onReplay
}: ReplayDiffPanelProps) {
  const [overrideText, setOverrideText] = useState('');
  const [parseError, setParseError] = useState<string | null>(null);

  const handleRunReplay = async () => {
    setParseError(null);
    let parsed: Record<string, unknown> | undefined;
    if (overrideText.trim().length > 0) {
      try {
        parsed = JSON.parse(overrideText) as Record<string, unknown>;
      } catch {
        setParseError('Override input must be valid JSON');
        return;
      }
    }
    await onReplay(parsed);
  };

  return (
    <section className="card" aria-label="Deterministic replay diff">
      <div className="card-header">
        <div>
          <h2 className="card-title">Deterministic Fixture Replay</h2>
          <div className="mono muted" style={{ fontSize: '0.78rem' }}>
            Baseline: {runId}
          </div>
        </div>
        <button
          type="button"
          className="btn btn-primary"
          disabled={replaying}
          onClick={() => void handleRunReplay()}
        >
          {replaying ? 'Replaying...' : 'Run Deterministic Replay'}
        </button>
      </div>

      <div className="field">
        <label htmlFor="replay-override-input">
          Optional Input Override JSON (empty reuses baseline input)
        </label>
        <textarea
          id="replay-override-input"
          className="textarea"
          style={{ minHeight: '64px' }}
          placeholder='{"amount": 25000}'
          value={overrideText}
          onChange={(e) => setOverrideText(e.target.value)}
        />
      </div>

      {(parseError || error) && (
        <div className="error-banner">{parseError ?? error}</div>
      )}

      {report && (
        <div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'space-between',
              marginBottom: '0.7rem'
            }}
          >
            <span className="mono" style={{ fontSize: '0.82rem' }}>
              Replay Run: {report.replayRunId}
            </span>
            <StatusBadge status={report.matched ? 'unchanged' : 'changed'} />
          </div>

          <table className="data-table">
            <thead>
              <tr>
                <th>Step</th>
                <th>Diff</th>
                <th>Status</th>
                <th>Changed Fields</th>
              </tr>
            </thead>
            <tbody>
              {report.entries.map((entry) => (
                <tr key={entry.stepId}>
                  <td>
                    <div style={{ fontWeight: 600 }}>{entry.stepName}</div>
                    <div className="mono muted" style={{ fontSize: '0.74rem' }}>
                      {entry.stepId}
                    </div>
                  </td>
                  <td>
                    <StatusBadge status={entry.diffKind} />
                  </td>
                  <td className="mono" style={{ fontSize: '0.78rem' }}>
                    {entry.baselineStatus ?? 'none'} -&gt;{' '}
                    {entry.replayStatus ?? 'none'}
                  </td>
                  <td className="mono" style={{ fontSize: '0.78rem' }}>
                    {entry.changedFields.length > 0
                      ? entry.changedFields.join(', ')
                      : 'none'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
