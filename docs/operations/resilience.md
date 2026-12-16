# Resilience: chaos checks

`npm run test:chaos` (`apps/api/test/chaos.chaos.test.ts`) runs on every push in CI. It starts real worker processes,
the real API, a local webhook receiver, and a **fault proxy** in front of Postgres and Redis that can drop every open
connection and refuse new ones, the same thing the app sees when a database restarts or the network fails. A proxy
instead of stopping the services keeps the checks runnable anywhere (CI, Windows services, Docker) without
administrator rights.

Results on 2026-12-16 (all three pass, about 85 s in total):

| Scenario                                                                                  | What is checked                                                                                                                                                                                                                                                    | Recovery time                  |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------ |
| **Worker killed** (`SIGKILL`) while it waits on a webhook delivery                        | A second worker takes over once the dead worker's queue lock expires (webhook timeout + 30 s); the orphaned attempt is recorded as `WorkerLost`, the retry policy runs the next attempt, the job completes. History: attempt 1 failed, 2 `WorkerLost`, 3 succeeded | ~60 s                          |
| **Redis down**: every connection dropped and refused while events and retries keep coming | Ingestion and retry requests still succeed (they only need Postgres; the rate limiter falls back to memory); retries wait in the outbox, not lost; when Redis is back all of them run and complete                                                                 | seconds after Redis returns    |
| **Postgres down** for 8 s                                                                 | The API answers 5xx quickly (no hanging), `/api/health` says 503; the client resends 50 events until accepted; afterwards exactly 50 jobs and 50 events exist (none lost, none doubled), both pending retries complete once                                        | seconds after Postgres returns |

## What the checks found and fixed

- **A dropped database connection could crash the process.** node-postgres raises an `error` event on the pool when
  an idle connection dies; Prisma's adapter listens for it only while it is connected and removes its listener when
  it reconnects. In that window the error was uncaught, which ends the process. `createDb` now keeps its own
  listeners on the pool and on every connection (`packages/db/src/index.ts`); the failure still surfaces on the
  next query, and the pool replaces the connection.
- **NUL characters crashed ingestion** (found by fuzzing): Postgres cannot store `U+0000` in text or JSON. They are
  now removed while the request body is parsed, and `%00` in URLs is answered with 400.

## How each failure is survived (design summary)

- **Worker crash or deploy:** BullMQ queue locks expire and stalled messages are run again; an attempt left running
  by a dead worker (heartbeat older than 30 s) is failed as `WorkerLost` and retried by policy. Outbox messages are
  claimed with `FOR UPDATE SKIP LOCKED` and published with their dedupe key as the queue job id, so a crash between
  publishing and marking never creates a second job.
- **Redis loss:** Postgres is the source of truth. Everything that must happen is written to the outbox in the same
  transaction as the change; the dispatcher publishes it whenever Redis is reachable. Even a Redis flush loses
  nothing: maintenance re-dispatches attempts whose message disappeared (`reconcileDispatches`, every 30 s).
- **Postgres loss:** requests fail fast (5 s connect timeout) with 5xx; the SDK keeps events in memory and resends
  them with the same ids; the worker's loops log and back off; connections are re-established when it returns.
