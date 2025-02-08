export type StepKind =
  | 'http_request'
  | 'transform'
  | 'condition'
  | 'human_approval'
  | 'webhook_emit';

export type RunStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'cancelled';

export type StepStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'succeeded'
  | 'failed'
  | 'skipped';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'expired';

export type ContractFieldType = 'string' | 'number' | 'boolean' | 'object' | 'array';

export interface ContractFieldDef {
  type: ContractFieldType;
  required?: boolean;
  min?: number;
  max?: number;
  enum?: Array<string | number>;
  properties?: Record<string, ContractFieldDef>;
  items?: ContractFieldDef;
}

export interface ContractSchemaDef {
  type: 'object';
  properties: Record<string, ContractFieldDef>;
  additionalProperties?: boolean;
}

export interface RetryPolicy {
  maxAttempts: number;
  initialDelayMs: number;
  backoffFactor: number;
  maxDelayMs?: number;
  retryableStatuses?: number[];
}

export interface StepDef {
  id: string;
  name: string;
  kind: StepKind;
  config: Record<string, unknown>;
  inputContract?: ContractSchemaDef;
  outputContract?: ContractSchemaDef;
  retry?: RetryPolicy;
}

export interface EdgeDef {
  id: string;
  from: string;
  to: string;
  when?: string;
  label?: string;
}

export interface WorkflowDef {
  id: string;
  name: string;
  version: number;
  description: string;
  entryStepId?: string;
  steps: StepDef[];
  edges: EdgeDef[];
  createdAt: string;
  updatedAt: string;
}

export interface WorkflowRun {
  id: string;
  workflowId: string;
  workflowVersion: number;
  status: RunStatus;
  input: Record<string, unknown>;
  output?: Record<string, unknown>;
  error?: string;
  replayFromRunId?: string;
  startedAt: string;
  updatedAt: string;
  completedAt?: string;
}

export interface StepExecution {
  id: string;
  runId: string;
  stepId: string;
  stepName: string;
  kind: StepKind;
  status: StepStatus;
  attempt: number;
  input?: unknown;
  output?: unknown;
  error?: string;
  startedAt?: string;
  completedAt?: string;
  durationMs?: number;
}

export interface ApprovalRequest {
  id: string;
  runId: string;
  stepId: string;
  workflowId: string;
  prompt: string;
  approverRole: string;
  status: ApprovalStatus;
  payload?: Record<string, unknown>;
  actor?: string;
  comment?: string;
  createdAt: string;
  expiresAt: string;
  decidedAt?: string;
}

export interface ReplayFixture {
  id: string;
  runId: string;
  stepId: string;
  kind: StepKind;
  output: unknown;
  capturedAt: string;
}

export interface ReplayDiffEntry {
  stepId: string;
  stepName: string;
  statusChanged: boolean;
  baselineStatus?: StepStatus;
  replayStatus?: StepStatus;
  diffKind: 'unchanged' | 'changed' | 'added' | 'removed';
  baselineOutput?: unknown;
  replayOutput?: unknown;
  changedFields: string[];
}

export interface ReplayReport {
  baselineRunId: string;
  replayRunId: string;
  workflowId: string;
  matched: boolean;
  entries: ReplayDiffEntry[];
  createdAt: string;
}

export type SseEventType =
  | 'run_started'
  | 'step_started'
  | 'step_succeeded'
  | 'step_failed'
  | 'step_skipped'
  | 'approval_required'
  | 'approval_resolved'
  | 'run_completed'
  | 'run_failed';

export interface RunEventRecord {
  id: number;
  runId: string;
  type: SseEventType;
  stepId?: string;
  timestamp: string;
  payload: Record<string, unknown>;
}

export interface DagNodeLayout {
  stepId: string;
  name: string;
  kind: StepKind;
  rank: number;
  row: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DagEdgeLayout {
  id: string;
  from: string;
  to: string;
  when?: string;
  label?: string;
  path: string;
  labelX: number;
  labelY: number;
}

export interface DagLayout {
  width: number;
  height: number;
  nodes: DagNodeLayout[];
  edges: DagEdgeLayout[];
}

export interface RunDetailResponse {
  run: WorkflowRun;
  workflow: WorkflowDef;
  steps: StepExecution[];
  approvals: ApprovalRequest[];
  events: RunEventRecord[];
  fixtures: ReplayFixture[];
}
