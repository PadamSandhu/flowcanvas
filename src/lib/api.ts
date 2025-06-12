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

