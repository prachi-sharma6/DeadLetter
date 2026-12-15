# 0013: Recovery engine

**Context.** Phase 4 lets users run failed jobs again: retry, replay, bulk retry, cancel, and jobs DeadLetter runs
itself. Work must never be lost or run twice when workers crash, Redis loses its data, users double-click, or agents
disconnect, all on free-tier hosting.

**Decisions.**

- **Ownership of an attempt decides who chooses retries.**
  - Attempts the customer's runtime starts on its own keep Phase 3's rule: the client's `willRetry` decides.
  - Attempts DeadLetter dispatches are _owned_: manual retries, replays, `POST /v1/jobs` jobs, and their automatic
    follow-ups. The project's retry policy decides their failures. `Job.dispatchedAttempt` marks the owned attempt.
  - A manual retry or replay starts a new _run_ (`runStartAttempt`), so the policy's attempt budget counts from it.
- **One dispatch path.** An owned attempt is first written to the transactional outbox, in the same transaction that
  changes the job. From there it goes to BullMQ (`dl-jobs`, dedupe key `attempt.<job>.<n>`) and then to the worker.
  - The worker's claim re-checks `dispatchedAttempt` and the status under the job row lock, then records the start
    in that same transaction.
  - Stale, duplicate and concurrent messages are therefore no-ops. A test with 3 workers shows each attempt runs
    exactly once.
  - Delays live in Postgres (`availableAt`), not in Redis.
- **Executors.**
  - **Pull (default):** the worker creates an `AgentCommand`. Agents long-poll `GET /v1/commands` and lease work
    (`FOR UPDATE SKIP LOCKED`, 60 s), renew the lease while running, and acknowledge.
    - An expired lease returns the command to the queue.
    - 3 lost deliveries fail the attempt as `AgentLost`.
    - A command no agent picks up within 24 h fails as `NoAgent`, a permanent failure.
    - The agent reports results through the normal ingestion path, so the same rules apply.
  - **Push:** a signed `POST` (HMAC-SHA256 over `<timestamp>.<body>`, with an Idempotency-Key header) to the
    project's webhook.
    - The secret is stored AES-256-GCM-encrypted under `APP_ENCRYPTION_KEY` and bound to the project.
    - Delivery is SSRF-safe: the resolved address is checked and pinned (no DNS rebinding); private, metadata,
      IPv4-mapped and IP-literal targets are refused; there are no redirects, a 1 MB response cap and a timeout.
    - 2xx means success. 408, 409, 425, 429, 5xx and timeouts are retryable. Other 4xx are permanent.
- **Leader-only maintenance.** BullMQ job schedulers on `dl-maintenance` make sure exactly one worker runs each tick:
  - reconcile every 30 s: re-dispatch due owned attempts whose message vanished, and fail push attempts left running
    by dead workers;
  - command expiry every 15 s;
  - retention hourly: finished jobs after the plan's 7 days, plus plumbing rows.
  - The outbox dispatcher stays a concurrent loop; `SKIP LOCKED` already makes that safe and keeps latency low.
- **Safety rails.**
  - Idempotency keys on retry and replay. A concurrent double-click returns the winner's operation.
  - Retry only from FAILED or DEAD_LETTER.
  - Replaying a COMPLETED job needs the project setting _and_ `acknowledgeCompleted`.
  - An override payload must keep the original's shape unless `allowShapeChange` is set.
  - A redacted stored payload needs an override.
  - "Cancel pending retry" only applies to retries DeadLetter scheduled.
- **Per-queue control.** Paused queues postpone dispatch. Concurrency limits use Redis slots that expire, so a crashed
  worker cannot wedge a queue.
- **Bulk operations** run in the background in chunks, in id order from a saved cursor. Each job goes through the
  single-job path with key `bulk:<op>:<job>`, so a resumed chunk never acts twice. There is progress and cancellation,
  and at most 3 active operations per project.

**Consequences.**

- Pull-mode handlers receive the stored, redacted payload, so customers should keep secrets out of payloads. For
  BullMQ, `bullmqRetryHandler` re-runs the original job with its real data.
- Pull mode is at-least-once: a handler that outlives its lease without renewing may run twice. Push deliveries carry
  an idempotency key for the same reason.
- `APP_ENCRYPTION_KEY` is a new production secret. Losing it makes stored webhook secrets unreadable (rotate them).
- The exit-criteria scenarios are integration tests:
  - Redis FLUSHDB, worker restart with a delayed retry, concurrent workers, graceful drain mid-delivery and queue
    concurrency (`apps/worker/test/engine.int.test.ts`);
  - crash mid-job, double-click, agent disconnect, lease theft and retention (`packages/core/test/engine.int.test.ts`);
  - the agent end to end with real BullMQ (`packages/sdk/test/agent.int.test.ts`).
