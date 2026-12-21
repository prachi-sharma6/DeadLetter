# DeadLetter

Monitor, inspect, debug, retry and recover failed background jobs.

> **Status: launched. All phases (0–8) are done.** Live at https://deadletter.onrender.com
> ([5-minute guide](https://deadletter.onrender.com/getting-started),
> [status page](https://stats.uptimerobot.com/GJaXkJCZfy)). The SDK is on npm as
> [`@deadletter/sdk`](https://www.npmjs.com/package/@deadletter/sdk). See [PLAN.md](PLAN.md) for the full history.

## Repository layout

| Path               | What                                                                     |
| ------------------ | ------------------------------------------------------------------------ |
| `apps/api`         | Express API; in production it also serves the built web app (one origin) |
| `apps/worker`      | Background worker: retries, webhooks, alerts, maintenance                |
| `apps/web`         | React + Vite + Tailwind dashboard                                        |
| `packages/shared`  | Pure TypeScript shared by every app (validation, domain logic)           |
| `packages/runtime` | Node helpers: logging, Redis, graceful shutdown, timeouts                |
| `packages/db`      | Prisma schema, migrations and client                                     |
| `packages/core`    | Server-side domain services (identity, ingestion, outbox, quotas)        |
| `packages/sdk`     | `@deadletter/sdk`, the npm package apps use to report jobs               |
| `examples`         | Runnable example apps (BullMQ)                                           |
| `docs/adr`         | Architecture decision records                                            |

## Requirements

- Node.js 24 LTS (`.nvmrc`); 26 also works locally
- PostgreSQL 14+ and Redis 7+ running locally (on Windows, [Memurai](https://www.memurai.com/) provides Redis)
- No Docker needed for development. The `Dockerfile` is only used by CI and the hosting platform.

## Getting started

```bash
npm install
cp .env.example .env         # set DATABASE_URL / REDIS_URL
cp .env.example .env.test    # point at a separate test database and Redis db 1
npm run db:generate
npm run dev                  # API :4000, worker, web :5173
```

Open <http://localhost:5173>. The page shows live database, Redis and worker status from `/api/health`.

## Scripts

| Command                                  | Does                                                         |
| ---------------------------------------- | ------------------------------------------------------------ |
| `npm run dev`                            | API + worker + web with reload                               |
| `npm run build`                          | Compile API/worker (tsup) and web (Vite) to `dist/`          |
| `npm run start:api` / `start:worker`     | Run the compiled output (what production runs)               |
| `npm run lint` / `typecheck` / `format`  | ESLint (type-aware), `tsc -b`, Prettier                      |
| `npm test`                               | Unit + integration tests                                     |
| `npm run test:unit` / `test:integration` | Integration tests need Postgres + Redis from `.env.test`     |
| `npm run bench`                          | 100k-job dashboard query benchmark (wipes the test database) |
| `npm run test:chaos`                     | Kill a worker mid-job, cut Redis, cut Postgres; nothing lost |
| `npm run load`                           | Ingestion load test against `LOAD_URL` (throwaway account)   |
| `npm run bench:storage`                  | Database bytes per job (wipes the test database)             |
| `npm run audit:prod`                     | Fail on high-severity advisories in production dependencies  |

## Reporting jobs from your app

1. Sign up at https://deadletter.onrender.com, create a project, and create an API key (**API keys** → **Create**).
   Copy the key: it is shown once.
2. Install the SDK and instrument your worker:

   ```js
   import { DeadLetter, instrumentBullMQ } from '@deadletter/sdk';

   const dl = new DeadLetter({ apiKey: process.env.DEADLETTER_API_KEY });
   instrumentBullMQ(dl, worker); // BullMQ
   await dl.track({ queue: 'emails', name: 'send', payload }, () => sendEmail(payload)); // anything else
   ```

3. Every attempt, failure, retry and dead letter now shows up in DeadLetter.

Details: [SDK README](packages/sdk/README.md), the runnable [BullMQ example](examples/bullmq-app), and the interactive
API reference at [/docs/api](https://deadletter.onrender.com/docs/api) (OpenAPI JSON at `/v1/openapi.json`). Apps in
other languages can call the HTTP API directly with `Authorization: Bearer <key>`.

## Health endpoints

- `GET /api/health/live`: process is up (no dependency checks; used for restarts)
- `GET /api/health`: Postgres + Redis reachable, live worker count, build version; `503` when degraded

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Security issues: [SECURITY.md](SECURITY.md).
