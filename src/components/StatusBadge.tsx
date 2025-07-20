import clsx from 'clsx';
import { ApprovalStatus, RunStatus, StepStatus } from '../shared/types';

export type BadgeStatus =
  | RunStatus
  | StepStatus
  | ApprovalStatus
  | 'unchanged'
  | 'changed'
  | 'added'
  | 'removed';

export function StatusBadge({
  status,
  className
}: {
  status: BadgeStatus;
  className?: string;
}) {
  return (
    <span className={clsx('badge', `badge-${status}`, className)}>
      {status.replace('_', ' ')}
    </span>
  );
}
