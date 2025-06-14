import {
  ApprovalRequest,
  ApprovalStatus,
  DagLayout,
  ReplayReport,
  RunDetailResponse,
  RunEventRecord,
  WorkflowDef,
  WorkflowRun
} from '../shared/types';

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      ...(init?.headers ?? {})
    }
  });
  const text = await res.text();
  const data = text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    const msg =
      typeof data.error === 'string' ? data.error : `Request failed (${res.status})`;
    throw new Error(msg);
  }
  return data as T;
}

export function fetchWorkflows(): Promise<{ workflows: WorkflowDef[] }> {
  return requestJson('/api/workflows');
}

export function fetchWorkflowDetail(id: string): Promise<{
  workflow: WorkflowDef;
  layout: DagLayout;
  runs: WorkflowRun[];
}> {
  return requestJson(`/api/workflows/${encodeURIComponent(id)}`);
}

export function createWorkflow(
  payload: Omit<WorkflowDef, 'id' | 'version' | 'createdAt' | 'updatedAt'> & {
    id?: string;
  }
): Promise<{ workflow: WorkflowDef; layout: DagLayout }> {
  return requestJson('/api/workflows', {
    method: 'POST',
    body: JSON.stringify(payload)
  });
}

export function triggerWorkflowRun(
  workflowId: string,
  input: Record<string, unknown>
): Promise<RunDetailResponse> {
  return requestJson(`/api/workflows/${encodeURIComponent(workflowId)}/runs`, {
    method: 'POST',
    body: JSON.stringify({ input })
  });
}

export function fetchRuns(workflowId?: string): Promise<{ runs: WorkflowRun[] }> {
  const qs = workflowId ? `?workflowId=${encodeURIComponent(workflowId)}` : '';
  return requestJson(`/api/runs${qs}`);
}

export function fetchRunDetail(runId: string): Promise<RunDetailResponse> {
  return requestJson(`/api/runs/${encodeURIComponent(runId)}`);
}

export function fetchApprovals(
  status?: ApprovalStatus
): Promise<{ approvals: ApprovalRequest[] }> {
  const qs = status ? `?status=${encodeURIComponent(status)}` : '';
  return requestJson(`/api/approvals${qs}`);
}

export function submitApprovalDecision(
  runId: string,
  stepId: string,
  payload: { decision: 'approve' | 'reject'; actor: string; comment?: string }
): Promise<RunDetailResponse> {
  return requestJson(
    `/api/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(stepId)}`,
    {
      method: 'POST',
      body: JSON.stringify(payload)
    }
  );
}

export function triggerReplay(
  runId: string,
  input?: Record<string, unknown>
): Promise<{ run: WorkflowRun; report: ReplayReport }> {
  return requestJson(`/api/runs/${encodeURIComponent(runId)}/replay`, {
    method: 'POST',
    body: JSON.stringify(input ? { input } : {})
  });
}

export function subscribeRunEvents(
  runId: string,
  onEvent: (event: RunEventRecord) => void,
  onError?: () => void
): () => void {
  const source = new EventSource(`/api/runs/${encodeURIComponent(runId)}/events`);
  const eventTypes = [
    'run_started',
    'step_started',
    'step_succeeded',
    'step_failed',
    'step_skipped',
    'approval_required',
    'approval_resolved',
    'run_completed',
    'run_failed'
  ];

  const handler = (msg: MessageEvent<string>) => {
    try {
      const parsed = JSON.parse(msg.data) as RunEventRecord;
      onEvent(parsed);
    } catch {
      return;
    }
  };

  for (const type of eventTypes) {
    source.addEventListener(type, handler as EventListener);
  }
  if (onError) {
    source.onerror = () => onError();
  }

  return () => {
    source.close();
  };
}
