# Changelog

All notable changes to `@deadletter/sdk` are documented here. The package follows
[Semantic Versioning](https://semver.org/): breaking changes only in a new major version.

## 1.1.1 (2026-12-17)

- Fix: a retry that `bullmqRetryHandler` (or any handler returning `HANDED_OFF`) passes back to BullMQ showed
  "Attempt n started" twice in the job's timeline, once from the agent and once from the BullMQ instrumentation. The
  agent now reports the start only once the handler shows it runs the job itself: it logs, finishes, or is still
  running after 2 seconds. The start time recorded is unchanged.

## 1.1.0 (2026-12-17)

Recovery: run DeadLetter retries and replays in your own process.

- `dl.agent({ handlers })` (pull mode) long-polls for work, runs the handler for the job's name, and reports the
  attempt. It renews its lease while running, so a crashed agent's work goes to another agent.
- `bullmqRetryHandler(queue, fallback?)` retries the original BullMQ job in place. Returning `HANDED_OFF` lets your
  own handlers do the same with other queues.
- `verifyWebhook(secret, headers, rawBody)` checks the signature and freshness of push-mode webhook deliveries.

## 1.0.0 (never published; its changes ship in 1.1.0)

First release.

- `DeadLetter` client: buffers events in memory and sends batches every second. It retries network errors, 408, 429
  and 5xx with exponential backoff and `Retry-After`. Every event carries an id and every batch an `Idempotency-Key`,
  so retries never double-count. Events wait in memory while the server is unreachable.
- `instrumentBullMQ(dl, worker)`: reports every attempt of a BullMQ worker, including whether BullMQ will retry it
  and `UnrecoverableError` as a permanent failure. It uses deterministic event ids, so replays are de-duplicated.
- `track()` wraps any async function as a job. `report()` sends raw events. `verify()` checks the API key.
- Payloads, results, log data and error text are redacted before they are sent. API keys and payloads are never
  logged.
- Zero runtime dependencies; ESM and CommonJS builds with type declarations; Node.js 20 or newer.
