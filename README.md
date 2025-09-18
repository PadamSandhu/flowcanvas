# flowcanvas

Visual DAG workflow runner with human-in-the-loop approval gates, Zod step input/output contracts, deterministic replay fixtures, and streaming SSE execution logs.

## Architecture

- **DAG Compiler & Layout (`src/engine/dag.ts`)**: Kahn topological ordering, Tarjan SCC cycle detection, unreachable-node checks, and layered cubic-Bezier geometry calculation for SVG rendering.
- **Expression & Predicate Evaluator (`src/engine/expressions.ts`)**: Safe template interpolation (`{{steps.enrich_risk.output.score}}`) and conditional edge guard evaluation without dynamic code execution.
- **Contract Validation & Retries (`src/engine/contracts.ts`, `src/engine/retry.ts`)**: Runtime `zod` schema generation for step input/output contracts and exponential backoff retries.
- **Durable Runner & Persistence (`src/engine/runner.ts`, `src/server/store.ts`, `src/server/sse.ts`)**: SQLite persistence (`sql.js`) for workflow definitions, runs, step checkpoints, approval requests, replay fixtures, and SSE event logs.
- **API & Studio UI (`src/server/app.ts`, `src/app/`, `src/components/`)**: Hono REST + SSE backend paired with a Next.js 15 + React 19 interactive DAG studio.

## Quickstart

```bash
npm install --no-package-lock
npm run seed
npm run dev
```

In a second terminal, start the Next.js studio UI:

```bash
npm run web
```

## API Endpoints

- `GET /api/health`
- `GET /api/workflows`, `POST /api/workflows`, `GET /api/workflows/:id`
- `POST /api/workflows/:id/runs`, `GET /api/runs`, `GET /api/runs/:runId`
- `GET /api/approvals`, `POST /api/runs/:runId/approvals/:stepId`
- `POST /api/runs/:runId/replay`
- `GET /api/runs/:runId/events` (Server-Sent Events)

## License

MIT
