# 0012: Public ingestion API and SDK

**Context.** Customer apps must report what their background jobs do: from BullMQ, cron scripts and anything else,
from many processes at once, over unreliable networks. Events will arrive late, twice and out of order.

**Decisions.**

- **Versioned public API at `/v1`**, separate from the console API at `/api`. It is authenticated only by project API
  keys (`Authorization: Bearer dl_live_…` or `X-API-Key`), never by cookies, so no CSRF or CORS applies. Scopes:
  `jobs:write` to report, `jobs:read` to read jobs.
- **Six event types:** `job.enqueued`, `job.started`, `job.succeeded`, `job.failed`, `job.cancelled` and `job.log`.
  Every event names its job (`job.id`, the customer's id, plus queue and name). The first event about a job creates
  it, along with its queue, so no separate "register" call is needed and lost events never block later ones.
- **REPORTED mode: the customer's runtime owns retries.**
  - A failure with `willRetry` becomes RETRYING.
  - A failure with `retryable: false` becomes FAILED.
  - Any other failure becomes DEAD_LETTER (retries exhausted).
  - Retry policies apply to MANAGED jobs (Phase 4).
- **Ordering rules** (`packages/shared/src/domain/reporting.ts`, pure and unit tested):
  - Attempt numbers order events, and an older attempt never moves the job back.
  - A finished attempt stays finished.
  - COMPLETED and CANCELLED are never reopened.
  - Missed events are bridged along the shortest legal path of the state machine.
  - Late events are still kept in the timeline, with a note.
- **One transaction per event, job row locked** (`SELECT … FOR UPDATE`) plus the version compare-and-swap.
  Concurrent reports for one job are serialized, and one bad event never fails the rest of its batch. The batch
  endpoint returns a result per event (`accepted`, `duplicate` or `rejected`, with a code).
- **Exactly-once effect with at-least-once delivery:**
  - `JobEvent.clientEventId` is unique per project. A re-sent event, even one racing with its own first copy, is
    answered as `duplicate` and changes nothing.
  - An optional `Idempotency-Key` header stores the whole response for 24 h. Failed requests release the key.
- **Limits, enforced in the same transaction:**
  - Daily new-job quota per project (counted only when a job is actually created) and a queue cap (50 per project).
  - Payload size from the plan (32 KB); metadata and log data ≤ 4 KB; results over 16 KB are stored as their size only.
  - Rate limits per IP (before auth), per key (600/min, exposed in `RateLimit-*` headers) and per project (1,200/min).
  - Timestamps more than 5 minutes in the future are rejected.
- **Redaction twice:**
  - The SDK redacts payloads, results, log data and error text before sending.
  - The server redacts again with the project's extra keys before storing.
  - Error groups are created at ingestion from the existing fingerprint.
- **OpenAPI generated, not written:**
  - The route registry plus the shared Zod schemas produce `/v1/openapi.json` (OpenAPI 3.0).
  - Swagger UI is served from our own origin at `/docs/api` (CSP unchanged).
  - A test fails if any route is undocumented.
- **SDK `@deadletter/sdk` with zero runtime dependencies:**
  - Its event types are hand-written, and a compile-time test proves they match the server schemas.
  - It buffers in memory, flushes every second in batches of at most 100 events and 512 KB, and retries with
    exponential backoff and jitter (honouring `Retry-After`).
  - It stops after 401/403 and halves the batch after 413. It never logs keys or payloads.
  - `instrumentBullMQ` mirrors BullMQ's own retry decision. Its event ids are deterministic, so replays de-duplicate.
- **Pull agent moved to Phase 4.** Running retries and replays inside the customer's process needs the server-side
  command queue (lease and acknowledge), which is part of the execution engine. Shipping the client half without it
  could not be tested end to end. It will be SDK 1.1, a backwards-compatible minor release.

**Consequences.**

- Each event costs one short transaction: about 5–8 queries on Supabase in the same region. That is ample for the
  free-tier quota (5,000 jobs per project per day). Phase 7 load-tests it.
- Publishing the SDK needs an npm account and token owned by the maintainer (`docs/sdk-release.md`).
