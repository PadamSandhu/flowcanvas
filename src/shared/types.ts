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

