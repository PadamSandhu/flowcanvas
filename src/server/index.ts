import path from 'node:path';
import { serve } from '@hono/node-server';
import { WorkflowRunner } from '../engine/runner';
import { createApp } from './app';
import { seedDatabase } from './seed-data';
import { SseEventHub } from './sse';
import { WorkflowStore } from './store';

async function main(): Promise<void> {
  const dbPath =
    process.env.FLOWCANVAS_DB_PATH ||
    path.resolve(process.cwd(), 'data', 'flowcanvas.sqlite');
  const port = Number(process.env.PORT || 4100);

  const store = await WorkflowStore.create(dbPath);
  const hub = new SseEventHub();
  const runner = new WorkflowRunner({ store, hub });

  await seedDatabase(store, runner);

  const app = createApp({ store, runner, hub });
  serve({
    fetch: app.fetch,
    port
  });

  process.stdout.write(`flowcanvas api listening on http://127.0.0.1:${port}\n`);
}

main().catch((err) => {
  process.stderr.write(`Failed to start server: ${String(err)}\n`);
  process.exit(1);
});
