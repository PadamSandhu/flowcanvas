import path from 'node:path';
import { WorkflowRunner } from '../src/engine/runner';
import { seedDatabase } from '../src/server/seed-data';
import { SseEventHub } from '../src/server/sse';
import { WorkflowStore } from '../src/server/store';

async function main(): Promise<void> {
  const dbPath =
    process.env.FLOWCANVAS_DB_PATH ||
    path.resolve(process.cwd(), 'data', 'flowcanvas.sqlite');
  const store = await WorkflowStore.create(dbPath);
  const hub = new SseEventHub();
  const runner = new WorkflowRunner({ store, hub });

  await seedDatabase(store, runner);

  const workflows = store.listWorkflows();
  const runs = store.listRuns();
  const approvals = store.listApprovals('pending');

  process.stdout.write(
    `Seeded ${workflows.length} workflows, ${runs.length} runs, ${approvals.length} pending approvals at ${dbPath}\n`
  );
  store.close();
}

main().catch((err) => {
  process.stderr.write(`Seed failed: ${String(err)}\n`);
  process.exit(1);
});
