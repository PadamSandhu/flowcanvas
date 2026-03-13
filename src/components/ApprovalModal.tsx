'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { ApprovalRequest } from '../shared/types';
import { StatusBadge } from './StatusBadge';

export interface ApprovalModalProps {
  approval: ApprovalRequest | null;
  open: boolean;
  submitting?: boolean;
  error?: string | null;
  onClose: () => void;
  onSubmit: (decision: {
    decision: 'approve' | 'reject';
    actor: string;
    comment?: string;
  }) => Promise<void> | void;
}

export function ApprovalModal({
  approval,
  open,
  submitting = false,
  error,
  onClose,
  onSubmit
}: ApprovalModalProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const [actor, setActor] = useState('nadia.patel@treasury');
  const [comment, setComment] = useState('');

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  if (!approval) return null;

  const handleAction = async (decision: 'approve' | 'reject') => {
    if (!actor.trim()) return;
    await onSubmit({
      decision,
      actor: actor.trim(),
      comment: comment.trim() || undefined
    });
  };

  return (
    <dialog
      ref={dialogRef}
      className="approval-dialog"
      aria-labelledby={titleId}
      open={open ? undefined : false}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="card-header">
        <div>
          <h1 id={titleId} className="card-title" style={{ fontSize: '1.08rem' }}>
            Approval Gate: {approval.stepId}
          </h1>
          <div className="mono muted" style={{ fontSize: '0.78rem' }}>
            Role: {approval.approverRole} · Expires: {approval.expiresAt}
          </div>
        </div>
        <StatusBadge status={approval.status} />
      </div>

      <p style={{ marginTop: 0, fontSize: '0.92rem' }}>{approval.prompt}</p>

      {approval.payload && (
        <div className="field">
          <label>Gate Context</label>
          <pre className="code-block">
            {JSON.stringify(approval.payload, null, 2)}
          </pre>
        </div>
      )}

      {error && <div className="error-banner">{error}</div>}

      <div className="field">
        <label htmlFor="approval-actor">Reviewer Identity</label>
        <input
          id="approval-actor"
          className="input"
          value={actor}
          onChange={(e) => setActor(e.target.value)}
          disabled={submitting}
          autoFocus
        />
      </div>

      <div className="field">
        <label htmlFor="approval-comment">Decision Note</label>
        <textarea
          id="approval-comment"
          className="textarea"
          style={{ minHeight: '68px' }}
          placeholder="Optional rationale for audit log"
          value={comment}
          onChange={(e) => setComment(e.target.value)}
          disabled={submitting}
        />
      </div>

      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.6rem' }}>
        <button
          type="button"
          className="btn"
          onClick={onClose}
          disabled={submitting}
        >
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-danger"
          disabled={submitting || !actor.trim()}
          onClick={() => void handleAction('reject')}
        >
          Reject
        </button>
        <button
          type="button"
          className="btn btn-success"
          disabled={submitting || !actor.trim()}
          onClick={() => void handleAction('approve')}
        >
          Approve & Resume
        </button>
      </div>
    </dialog>
  );
}
