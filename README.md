# flowcanvas

Runs a series of tasks, some of which may require approval before proceeding. Tasks and their dependencies form a DAG, which is validated, as are inputs and expected outputs for each task using Zod. State is written to SQLite at each point requiring approval, and logs for the current task streamed to the client. Tasks may call out to external systems and record responses to allow subsequent runs to be replayed, and results compared. Written with Hono and Next.js.

## Quick Start

```bash
npm install --no-package-lock
npm run seed
npm run dev
```

Start the Next.js UI in a second terminal:

```bash
npm run web
```

## HTTP Routes

- `GET /api/health`
- `GET /api/workflows` / `POST /api/workflows` / `GET /api/workflows/:id`
- `POST /api/workflows/:id/runs` / `GET /api/runs` / `GET /api/runs/:runId`
- `GET /api/approvals` / `POST /api/runs/:runId/approvals/:stepId`
- `POST /api/runs/:runId/replay`
- `GET /api/runs/:runId/events`

## Tests

```bash
npm test
```

## License

MIT
