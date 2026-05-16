<div align="center">

<h1>flowcanvas</h1>

<img alt="FlowCanvas DAG run paused at approval gate with live logs" src="./docs/demo.gif">

</div>

`flowcanvas` runs a DAG of tasks, some of which may require approval before proceeding, all without tying up a worker process. At start-up time it checks that there are no cycles in the DAG, and uses Zod to check that all steps conform to their declared input and output schemas. On hitting an approval step, the outputs so far are written out to an SQLite database, and events describing the progress of tasks to date are available via SSE from `/api/runs/:runId/events`.

## Run lifecycle

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="./docs/architecture-dark.svg">
  <source media="(prefers-color-scheme: light)" srcset="./docs/architecture-light.svg">
  <img alt="FlowCanvas Architecture" src="./docs/architecture-light.svg">
</picture>

```mermaid
stateDiagram-v2
    [*] --> queued : startRun
    queued --> running : run_started
    running --> waiting_approval : approval_required
    waiting_approval --> running : approved
    waiting_approval --> failed : rejected or expired
    running --> succeeded : run_completed
    running --> failed : run_failed
    succeeded --> [*]
    failed --> [*]
```

## Fixture replay

Any HTTP requests made will have their response code and body stored, so POSTing to `/api/runs/:runId/replay` will run all the tasks using these values, and compare results at each step with those from the original run. This is very useful when changing, for example, prompts, or transformation code, and wanting to avoid making further calls on external services. Of course any tasks performing other side-effects would need to be appropriately mocked.

## Running locally

After populating some example workflows, run the Hono server and the Next.js front end on port 3000. Various endpoints are provided to list workflows (`/api/workflows`), runs (`/api/runs`) and approvals required (`/api/approvals`), and to approve a step (`POST /api/runs/:runId/approvals/:stepId`).

```bash
npm install
npm run seed
npm run dev
```

<details>
<summary><code>npm run web</code> &amp; <code>npm test</code></summary>

```bash
npm run web
```

```bash
npm test
```

</details>
