import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import initSqlJs, { SqlDatabase } from 'sql.js';
import {
  ApprovalRequest,
  ApprovalStatus,
  ReplayFixture,
  RunEventRecord,
  RunStatus,
  SseEventType,
  StepExecution,
  StepKind,
  StepStatus,
  WorkflowDef,
  WorkflowRun
} from '../shared/types';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS workflows (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  version INTEGER NOT NULL,
  description TEXT NOT NULL,
  entry_step_id TEXT,
  steps_json TEXT NOT NULL,
  edges_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS workflow_runs (
  id TEXT PRIMARY KEY,
  workflow_id TEXT NOT NULL,
  workflow_version INTEGER NOT NULL,
  status TEXT NOT NULL,
  input_json TEXT NOT NULL,
  output_json TEXT,
  error TEXT,
  replay_from_run_id TEXT,
  started_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  completed_at TEXT
);

CREATE TABLE IF NOT EXISTS step_executions (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  step_name TEXT NOT NULL,
  kind TEXT NOT NULL,
  status TEXT NOT NULL,
  attempt INTEGER NOT NULL,
  input_json TEXT,
  output_json TEXT,
  error TEXT,
  started_at TEXT,
  completed_at TEXT,
  duration_ms INTEGER,
  UNIQUE(run_id, step_id)
);

CREATE TABLE IF NOT EXISTS approval_requests (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  prompt TEXT NOT NULL,
  approver_role TEXT NOT NULL,
  status TEXT NOT NULL,
  payload_json TEXT,
  actor TEXT,
  comment TEXT,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  decided_at TEXT,
  UNIQUE(run_id, step_id)
);

CREATE TABLE IF NOT EXISTS replay_fixtures (
  id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL,
  step_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  output_json TEXT NOT NULL,
  captured_at TEXT NOT NULL,
  UNIQUE(run_id, step_id)
);

CREATE TABLE IF NOT EXISTS run_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id TEXT NOT NULL,
  type TEXT NOT NULL,
  step_id TEXT,
  timestamp TEXT NOT NULL,
  payload_json TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_runs_workflow ON workflow_runs(workflow_id);
CREATE INDEX IF NOT EXISTS idx_steps_run ON step_executions(run_id);
CREATE INDEX IF NOT EXISTS idx_approvals_status ON approval_requests(status);
CREATE INDEX IF NOT EXISTS idx_events_run ON run_events(run_id);
`;

function parseJson<T>(raw: unknown): T | undefined {
  if (typeof raw !== 'string' || raw.length === 0) return undefined;
  return JSON.parse(raw) as T;
}

function asString(val: unknown): string {
  return typeof val === 'string' ? val : String(val ?? '');
}

function asOptionalString(val: unknown): string | undefined {
  return typeof val === 'string' && val.length > 0 ? val : undefined;
}

export class WorkflowStore {
  private constructor(
    private readonly db: SqlDatabase,
    private readonly dbPath?: string
  ) {}

  static async create(dbPath?: string): Promise<WorkflowStore> {
    const require = createRequire(import.meta.url);
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
    const wasmBinary = fs.readFileSync(wasmPath);
    const SQL = await initSqlJs({ wasmBinary });

    let existing: Buffer | undefined;
    if (dbPath && dbPath !== ':memory:' && fs.existsSync(dbPath)) {
      existing = fs.readFileSync(dbPath);
    }

    const db = existing ? new SQL.Database(existing) : new SQL.Database();
    db.run(SCHEMA_SQL);
    const store = new WorkflowStore(db, dbPath);
    store.persist();
    return store;
  }

  private persist(): void {
    if (!this.dbPath || this.dbPath === ':memory:') return;
    const dir = path.dirname(this.dbPath);
    fs.mkdirSync(dir, { recursive: true });
    const data = Buffer.from(this.db.export());
    const tmpPath = `${this.dbPath}.tmp-${process.pid}`;
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, this.dbPath);
  }

  private queryAll(
    sql: string,
    params: unknown[] = []
  ): Array<Record<string, unknown>> {
    const stmt = this.db.prepare(sql);
    const rows: Array<Record<string, unknown>> = [];
    try {
      stmt.bind(params);
      while (stmt.step()) {
        rows.push(stmt.getAsObject());
      }
    } finally {
      stmt.free();
    }
    return rows;
  }

  private queryOne(
    sql: string,
    params: unknown[] = []
  ): Record<string, unknown> | undefined {
    const rows = this.queryAll(sql, params);
    return rows[0];
  }

  saveWorkflow(workflow: WorkflowDef): WorkflowDef {
    this.db.run(
      `INSERT INTO workflows (id, name, version, description, entry_step_id, steps_json, edges_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         version = excluded.version,
         description = excluded.description,
         entry_step_id = excluded.entry_step_id,
         steps_json = excluded.steps_json,
         edges_json = excluded.edges_json,
         updated_at = excluded.updated_at`,
      [
        workflow.id,
        workflow.name,
        workflow.version,
        workflow.description,
        workflow.entryStepId ?? null,
        JSON.stringify(workflow.steps),
        JSON.stringify(workflow.edges),
        workflow.createdAt,
        workflow.updatedAt
      ]
    );
    this.persist();
    return workflow;
  }

  getWorkflow(id: string): WorkflowDef | undefined {
    const row = this.queryOne('SELECT * FROM workflows WHERE id = ?', [id]);
    if (!row) return undefined;
    return this.mapWorkflow(row);
  }

  listWorkflows(): WorkflowDef[] {
    const rows = this.queryAll(
      'SELECT * FROM workflows ORDER BY updated_at DESC, name ASC'
    );
    return rows.map((row) => this.mapWorkflow(row));
  }

  private mapWorkflow(row: Record<string, unknown>): WorkflowDef {
    return {
      id: asString(row.id),
      name: asString(row.name),
      version: Number(row.version),
      description: asString(row.description),
      entryStepId: asOptionalString(row.entry_step_id),
      steps: parseJson(row.steps_json) ?? [],
      edges: parseJson(row.edges_json) ?? [],
      createdAt: asString(row.created_at),
      updatedAt: asString(row.updated_at)
    };
  }

  createRun(run: WorkflowRun): WorkflowRun {
    this.db.run(
      `INSERT INTO workflow_runs (id, workflow_id, workflow_version, status, input_json, output_json, error, replay_from_run_id, started_at, updated_at, completed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        run.id,
        run.workflowId,
        run.workflowVersion,
        run.status,
        JSON.stringify(run.input),
        run.output !== undefined ? JSON.stringify(run.output) : null,
        run.error ?? null,
        run.replayFromRunId ?? null,
        run.startedAt,
        run.updatedAt,
        run.completedAt ?? null
      ]
    );
    this.persist();
    return run;
  }

  updateRun(run: WorkflowRun): WorkflowRun {
    this.db.run(
      `UPDATE workflow_runs
       SET status = ?, output_json = ?, error = ?, updated_at = ?, completed_at = ?
       WHERE id = ?`,
      [
        run.status,
        run.output !== undefined ? JSON.stringify(run.output) : null,
        run.error ?? null,
        run.updatedAt,
        run.completedAt ?? null,
        run.id
      ]
    );
    this.persist();
    return run;
  }

  getRun(runId: string): WorkflowRun | undefined {
    const row = this.queryOne('SELECT * FROM workflow_runs WHERE id = ?', [runId]);
    return row ? this.mapRun(row) : undefined;
  }

  listRuns(workflowId?: string): WorkflowRun[] {
    const rows = workflowId
      ? this.queryAll(
          'SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY started_at DESC',
          [workflowId]
        )
      : this.queryAll('SELECT * FROM workflow_runs ORDER BY started_at DESC');
    return rows.map((row) => this.mapRun(row));
  }

  private mapRun(row: Record<string, unknown>): WorkflowRun {
    return {
      id: asString(row.id),
      workflowId: asString(row.workflow_id),
      workflowVersion: Number(row.workflow_version),
      status: asString(row.status) as RunStatus,
      input: parseJson<Record<string, unknown>>(row.input_json) ?? {},
      output: parseJson<Record<string, unknown>>(row.output_json),
      error: asOptionalString(row.error),
      replayFromRunId: asOptionalString(row.replay_from_run_id),
      startedAt: asString(row.started_at),
      updatedAt: asString(row.updated_at),
      completedAt: asOptionalString(row.completed_at)
    };
  }

  upsertStepExecution(step: StepExecution): StepExecution {
    this.db.run(
      `INSERT INTO step_executions (id, run_id, step_id, step_name, kind, status, attempt, input_json, output_json, error, started_at, completed_at, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, step_id) DO UPDATE SET
         status = excluded.status,
         attempt = excluded.attempt,
         input_json = excluded.input_json,
         output_json = excluded.output_json,
         error = excluded.error,
         started_at = excluded.started_at,
         completed_at = excluded.completed_at,
         duration_ms = excluded.duration_ms`,
      [
        step.id,
        step.runId,
        step.stepId,
        step.stepName,
        step.kind,
        step.status,
        step.attempt,
        step.input !== undefined ? JSON.stringify(step.input) : null,
        step.output !== undefined ? JSON.stringify(step.output) : null,
        step.error ?? null,
        step.startedAt ?? null,
        step.completedAt ?? null,
        step.durationMs ?? null
      ]
    );
    this.persist();
    return step;
  }

  getStepExecution(runId: string, stepId: string): StepExecution | undefined {
    const row = this.queryOne(
      'SELECT * FROM step_executions WHERE run_id = ? AND step_id = ?',
      [runId, stepId]
    );
    return row ? this.mapStepExecution(row) : undefined;
  }

  getStepExecutions(runId: string): StepExecution[] {
    const rows = this.queryAll(
      'SELECT * FROM step_executions WHERE run_id = ? ORDER BY rowid ASC',
      [runId]
    );
    return rows.map((row) => this.mapStepExecution(row));
  }

  private mapStepExecution(row: Record<string, unknown>): StepExecution {
    return {
      id: asString(row.id),
      runId: asString(row.run_id),
      stepId: asString(row.step_id),
      stepName: asString(row.step_name),
      kind: asString(row.kind) as StepKind,
      status: asString(row.status) as StepStatus,
      attempt: Number(row.attempt),
      input: parseJson(row.input_json),
      output: parseJson(row.output_json),
      error: asOptionalString(row.error),
      startedAt: asOptionalString(row.started_at),
      completedAt: asOptionalString(row.completed_at),
      durationMs:
        typeof row.duration_ms === 'number' ? row.duration_ms : undefined
    };
  }

  upsertApprovalRequest(approval: ApprovalRequest): ApprovalRequest {
    this.db.run(
      `INSERT INTO approval_requests (id, run_id, step_id, workflow_id, prompt, approver_role, status, payload_json, actor, comment, created_at, expires_at, decided_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, step_id) DO UPDATE SET
         status = excluded.status,
         payload_json = excluded.payload_json,
         actor = excluded.actor,
         comment = excluded.comment,
         decided_at = excluded.decided_at`,
      [
        approval.id,
        approval.runId,
        approval.stepId,
        approval.workflowId,
        approval.prompt,
        approval.approverRole,
        approval.status,
        approval.payload !== undefined ? JSON.stringify(approval.payload) : null,
        approval.actor ?? null,
        approval.comment ?? null,
        approval.createdAt,
        approval.expiresAt,
        approval.decidedAt ?? null
      ]
    );
    this.persist();
    return approval;
  }

  getApprovalRequest(runId: string, stepId: string): ApprovalRequest | undefined {
    const row = this.queryOne(
      'SELECT * FROM approval_requests WHERE run_id = ? AND step_id = ?',
      [runId, stepId]
    );
    return row ? this.mapApproval(row) : undefined;
  }

  listApprovals(status?: ApprovalStatus): ApprovalRequest[] {
    const rows = status
      ? this.queryAll(
          'SELECT * FROM approval_requests WHERE status = ? ORDER BY created_at DESC',
          [status]
        )
      : this.queryAll('SELECT * FROM approval_requests ORDER BY created_at DESC');
    return rows.map((row) => this.mapApproval(row));
  }

  listRunApprovals(runId: string): ApprovalRequest[] {
    const rows = this.queryAll(
      'SELECT * FROM approval_requests WHERE run_id = ? ORDER BY created_at ASC',
      [runId]
    );
    return rows.map((row) => this.mapApproval(row));
  }

  private mapApproval(row: Record<string, unknown>): ApprovalRequest {
    return {
      id: asString(row.id),
      runId: asString(row.run_id),
      stepId: asString(row.step_id),
      workflowId: asString(row.workflow_id),
      prompt: asString(row.prompt),
      approverRole: asString(row.approver_role),
      status: asString(row.status) as ApprovalStatus,
      payload: parseJson<Record<string, unknown>>(row.payload_json),
      actor: asOptionalString(row.actor),
      comment: asOptionalString(row.comment),
      createdAt: asString(row.created_at),
      expiresAt: asString(row.expires_at),
      decidedAt: asOptionalString(row.decided_at)
    };
  }

  saveReplayFixture(fixture: ReplayFixture): ReplayFixture {
    this.db.run(
      `INSERT INTO replay_fixtures (id, run_id, step_id, kind, output_json, captured_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(run_id, step_id) DO UPDATE SET
         output_json = excluded.output_json,
         captured_at = excluded.captured_at`,
      [
        fixture.id,
        fixture.runId,
        fixture.stepId,
        fixture.kind,
        JSON.stringify(fixture.output),
        fixture.capturedAt
      ]
    );
    this.persist();
    return fixture;
  }

  listReplayFixtures(runId: string): ReplayFixture[] {
    const rows = this.queryAll(
      'SELECT * FROM replay_fixtures WHERE run_id = ? ORDER BY captured_at ASC',
      [runId]
    );
    return rows.map((row) => ({
      id: asString(row.id),
      runId: asString(row.run_id),
      stepId: asString(row.step_id),
      kind: asString(row.kind) as StepKind,
      output: parseJson(row.output_json),
      capturedAt: asString(row.captured_at)
    }));
  }

  appendRunEvent(
    runId: string,
    type: SseEventType,
    payload: Record<string, unknown>,
    stepId?: string,
    timestamp = new Date().toISOString()
  ): RunEventRecord {
    this.db.run(
      `INSERT INTO run_events (run_id, type, step_id, timestamp, payload_json)
       VALUES (?, ?, ?, ?, ?)`,
      [runId, type, stepId ?? null, timestamp, JSON.stringify(payload)]
    );
    const idRow = this.queryOne('SELECT last_insert_rowid() AS id');
    const id = Number(idRow?.id ?? 0);
    this.persist();
    return {
      id,
      runId,
      type,
      stepId,
      timestamp,
      payload
    };
  }

  listRunEvents(runId: string): RunEventRecord[] {
    const rows = this.queryAll(
      'SELECT * FROM run_events WHERE run_id = ? ORDER BY id ASC',
      [runId]
    );
    return rows.map((row) => ({
      id: Number(row.id),
      runId: asString(row.run_id),
      type: asString(row.type) as SseEventType,
      stepId: asOptionalString(row.step_id),
      timestamp: asString(row.timestamp),
      payload: parseJson<Record<string, unknown>>(row.payload_json) ?? {}
    }));
  }

  close(): void {
    this.db.close();
  }
}
