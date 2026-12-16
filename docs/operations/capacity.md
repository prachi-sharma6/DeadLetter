# Capacity: load test and storage budget

Measured 2026-12-16 (Phase 7). Rerun after changes to ingestion, the data model or the hosting plan.

## Ingestion load test

`npm run load` (`apps/api/bench/load.ts`) signs up a throwaway account, sends realistic job lifecycles the way the SDK
does (batched, flushed every second, ids on every event, resent on 429/5xx with `Retry-After`), times the dashboard
overview once a second meanwhile, checks that every job arrived with the right final state, then deletes the account.
Each job sends 3 events: enqueued, started, then succeeded (90%) or failed for good (10%).

```powershell
$env:LOAD_URL='http://localhost:4300'; $env:LOAD_RATE='50'; $env:LOAD_SECONDS='60'; npm run load
```

The local runs use the `render-like` launch profile: the production build, `NODE_ENV=production`, the in-process
worker, `DATABASE_POOL_MAX=5`, `WORKER_CONCURRENCY=2`, rate limits on, `--single-threaded-gc`. Local CPU is not
limited, so local numbers show what the code can do; the live numbers show what the free plan allows.

| Where                                | Offered      | Achieved | Batch latency p50 / p95 | Dashboard during load p50 / p95 | Lost events |
| ------------------------------------ | ------------ | -------- | ----------------------- | ------------------------------- | ----------- |
| Local, render-like                   | 50 events/s  | 50.8 /s  | 262 / 408 ms            | 11 / 25 ms                      | 0 of 1,500  |
| Local, render-like                   | 200 events/s | 202 /s   | 502 / 604 ms            | n/a                             | 0 of 6,000  |
| Local, render-like (overload)        | 400 events/s | 357 /s   | 2.1 / 3.7 s             | 13 / 22 ms                      | 0 of 12,000 |
| Live, Render free, **before** tuning | 50 events/s  | 28 /s    | 122 / 136 s             | n/a                             | 0 of 6,000  |
| Live, Render free, after tuning      | 30 events/s  | 20 /s    | see below               | 305 / 572 ms                    | 0 of 1,800  |

**What limits the free plan: CPU.** Render's free instance has 0.1 CPU. Ingestion cost 2.57 ms of CPU per event
(`packages/core/bench/ingest-cpu.ts`), which caps one instance near 38 events/s; above that, requests queued for
minutes and the dashboard, sharing the same CPU, froze with them. No event was ever lost: the client kept resending
until accepted.

**Tuning applied (Phase 7):**

1. `--single-threaded-gc` in the production image. On a fraction of a CPU, parallel garbage-collection threads only
   compete with the main thread; one thread does the same work with less CPU (−25%).
2. One duplicate-check query per batch instead of one per event (−8%).

   Together: **2.57 → 1.75 ms of CPU per event**, a ceiling of about **57 events/s** on 0.1 CPU before HTTP overhead.

3. **Load shedding** (`apps/api/src/http/load-shed.ts`): at most `DATABASE_POOL_MAX - 2` reports are processed at
   once, up to 20 wait at most 5 s, the rest get `503` with `Retry-After: 5`. The SDK keeps those events in memory
   (10,000 by default) and resends them, so overload delays events instead of losing them, and the dashboard stays
   responsive (13 ms at 400 events/s locally, against seconds of queueing before).
4. Pool size stays at 5 per process: Supabase's free session pooler allows 15 clients, and the API and the
   in-process worker share one pool. With load shedding, 2 connections always remain for the dashboard and the
   worker. Batch size stays at the SDK default (up to 100 events, flushed every second). Each event is applied in
   its own transaction, so a bigger batch saves only HTTP overhead, and smaller batches keep each shed request cheap.

**For scale:** the free plan's quota is 5,000 jobs per project per day, which is 15,000 events a day, an average of
0.17 events/s. The free instance sustains about 20 events/s, over a hundred times that average, and bursts above
it are delayed, not lost. **The plan's example target of 50 events/s sustained is not reachable on Render's free
plan (0.1 CPU)**; it needs a paid instance (more CPU) or more instances.

### Live run after tuning

2026-12-16, `LOAD_RATE=30 LOAD_SECONDS=60` against https://deadletter.onrender.com (a throwaway account,
deleted afterwards):

- 1,800 events (600 jobs) all accepted: 600 jobs stored, 540 completed, 60 failed, as sent. **No event lost.**
- Sustained throughput: **20.3 events/s** (60 s of sending took 88.6 s to be fully accepted).
- 78 tries were turned away with `503` + `Retry-After` and sent again (60 batches, 138 tries in all).
- Time from a batch's first try until accepted: p50 10.7 s, p95 50 s, max 78 s.
- Dashboard overview during the load: p50 305 ms, p95 572 ms, max 1.8 s. Before load shedding the dashboard waited
  as long as the ingestion queue (minutes).

At 50 events/s offered (before the script retried like the SDK) one batch was still being turned away after 30
tries; the SDK would have kept it and sent it later. Ingestion throughput was 28 events/s before load shedding,
when reports could take all 5 database connections; the gate keeps 2 for the dashboard and the worker, trading some
ingestion speed for a dashboard that stays usable. `INGEST_CONCURRENCY` can raise the gate when the dashboard
matters less.

## Storage budget and retention

`packages/core/bench/storage.ts` ingests 5,000 realistic jobs (300-byte payload, metadata, 3 events, 1 attempt;
10% fail with a 1.5 KB stack trace) through the real ingestion code and measures table sizes after `VACUUM`:

| Table           | Bytes per job |
| --------------- | ------------- |
| JobEvent        | 1,181         |
| Job             | 1,042         |
| JobPayload      | 611           |
| JobAttempt      | 496           |
| everything else | 175           |
| **Total**       | **~3,500**    |

A project at its daily limit every day keeps 35,000 jobs under the 7-day retention, about **123 MB**. The free
Supabase database holds 500 MB, about 140,000 jobs, so **four** such projects would fill it, and a full Supabase
database turns read-only, which stops ingestion for everyone.

So retention adapts (`effectiveRetentionDays` in `packages/core/src/recovery/maintenance.ts`, run hourly):

| Database size (of `STORAGE_BUDGET_MB`, default 500) | Finished jobs kept |
| --------------------------------------------------- | ------------------ |
| below 75%                                           | 7 days (the plan)  |
| 75% to 90%                                          | 3 days             |
| 90% and above                                       | 1 day              |

Jobs that are queued, running, retrying or waiting are never deleted. The worker logs a warning
(`database near its size budget`) whenever retention is shortened; that warning means it is time to raise the
plan or reduce quotas. Each run deletes at most 10,000 finished jobs in batches of 500, enough for 20 projects at
their limit.

Other tables: rollups 7 days (minute) and 32 days (hour), dispatched outbox messages 1 day, notifications and alert
deliveries 30 days, the audit log 1 year, usage counters 90 days, invitations 30 days after they expired or were
accepted, expired sessions, tokens and idempotency records after a day.

Postgres does not give deleted space back to the operating system; autovacuum makes it reusable, so the size levels
off. If the size must shrink (for example after an incident), see "Database full" in the backup runbook.
