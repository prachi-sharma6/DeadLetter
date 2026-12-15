# @deadletter/sdk

Report your background jobs to [DeadLetter](https://deadletter.onrender.com): every attempt, failure, retry and dead
letter, grouped by error, with the job's payload for inspection. Works with BullMQ out of the box and with any other
job runner through `track()`.

- **Never slows your jobs down.** Events are buffered in memory and sent in batches every second.
- **Never loses or double-counts events.** Failed requests are retried with backoff; every event has an id, so a
  retried request is de-duplicated by the server. If DeadLetter is unreachable, events wait in memory.
- **Never leaks secrets.** Passwords, tokens, API keys and similar fields are redacted before anything leaves your
  process. The SDK never logs your API key or payloads.
- **No dependencies.** Node.js 20 or newer.

## Install

```bash
npm install @deadletter/sdk
```

Create an API key in the dashboard (your project → **API keys**) and expose it as `DEADLETTER_API_KEY`.

## BullMQ

```js
import { Worker } from 'bullmq';
import { DeadLetter, instrumentBullMQ } from '@deadletter/sdk';

const dl = new DeadLetter(); // reads DEADLETTER_API_KEY

const worker = new Worker('emails', async (job) => sendEmail(job.data), { connection });
instrumentBullMQ(dl, worker);

// On shutdown: stop the worker first, then send what is left.
process.on('SIGTERM', async () => {
  await worker.close();
  await dl.shutdown();
});
```

That's all. DeadLetter now sees every job the worker runs. A job BullMQ will retry shows as **RETRYING**. One that
ran out of attempts shows as **DEAD_LETTER**. One that threw `UnrecoverableError` shows as **FAILED**.

Options: `instrumentBullMQ(dl, worker, { capturePayload, captureResult, workerId, metadata })`.

- `capturePayload` (default `true`): send `job.data`, redacted. Set it to `false` if job data must not leave your
  servers.
- `captureResult` (default `false`): send the processor's return value.
- `workerId`: shown on each attempt. Defaults to `hostname:pid`.
- `metadata(job)`: extra context to attach to each job, such as `{ region: 'eu' }`.

## Any other job runner: `track()`

```js
const dl = new DeadLetter();

await dl.track(
  { id: order.id, queue: 'orders', name: 'charge-card', payload: { orderId: order.id }, attempt, maxAttempts: 3 },
  async (ctx) => {
    ctx.log('charging card', { amount: order.total });
    return chargeCard(order);
  },
);
```

`track()` reports the job as enqueued (on attempt 1), started, then succeeded or failed. It returns your function's
result and re-throws its error unchanged. Pass the same `id` for every attempt of the same job. `willRetry` (a boolean,
or a function of the error) tells DeadLetter whether your code will try again.

## Low level: `report()`

```js
dl.report({
  type: 'job.failed',
  job: { id: 'invoice-7', queue: 'billing', name: 'render-pdf' },
  attempt: 2,
  error: { type: 'TimeoutError', message: 'renderer timed out' },
  willRetry: true,
});
```

Event types: `job.enqueued`, `job.started`, `job.succeeded`, `job.failed`, `job.cancelled`, `job.log`. The full
schema is in the [API reference](https://deadletter.onrender.com/docs/api).

## Recovering jobs: retry and replay

DeadLetter can run a failed job again from the dashboard or the API.

- **Retry** runs a FAILED or DEAD_LETTER job once more, and the project's retry policy then decides any automatic
  retries.
- **Replay** runs a finished job again as a new job, optionally with a corrected payload.

The job has to run somewhere. Choose a mode per project (Project settings → Recovery):

### Pull mode (default): the agent runs it in your process

No webhook and no open port: the agent long-polls DeadLetter for work.

```js
const agent = dl
  .agent({
    handlers: {
      'send-welcome': async (payload, ctx) => sendWelcome(payload), // by job name
      '*': bullmqRetryHandler(emailQueue), // everything else: retry the original BullMQ job in place
    },
  })
  .start();

// on shutdown
await agent.stop();
await dl.shutdown();
```

- **Handlers** get the stored payload. Redacted fields arrive as `"[REDACTED]"`, so keep secrets out of job payloads.
- **`ctx` gives you** `attempt`, `trigger` (`MANUAL_RETRY`, `REPLAY`, `AUTO_RETRY` or `INITIAL`), `log()`, and a
  `signal` that aborts if the lease is lost.
- **`bullmqRetryHandler(queue, fallback?)`** calls `job.retry()` on the original BullMQ job, so your normal processor
  runs it and `instrumentBullMQ` reports it. If the job is no longer in Redis, the optional `fallback` handler runs
  instead.
- **If the agent crashes**, its lease runs out after 60 s and another agent picks the command up. After 3 lost
  deliveries the attempt fails as `AgentLost`, and the retry policy decides what happens next.

### Push mode: DeadLetter calls your webhook

Set a public `https` webhook URL and create a signing secret in project settings. Each attempt is a signed `POST`.

```js
import express from 'express';
import { verifyWebhook } from '@deadletter/sdk';

app.post('/deadletter', express.raw({ type: 'application/json' }), async (req, res) => {
  if (!verifyWebhook(process.env.DEADLETTER_WEBHOOK_SECRET, req.headers, req.body.toString())) {
    return res.sendStatus(401);
  }
  const delivery = JSON.parse(req.body.toString()); // { deliveryId, attempt, trigger, job, payload, metadata }
  await runJob(delivery.job.name, delivery.payload);
  res.json({ ok: true }); // 2xx = success (a JSON body is stored as the result)
});
```

How DeadLetter reads your webhook's response:

| Response                              | Outcome                               |
| ------------------------------------- | ------------------------------------- |
| 2xx                                   | Success                               |
| 408, 409, 425, 429, 5xx, or a timeout | Failure that the retry policy retries |
| Any other 4xx                         | Permanent failure (FAILED)            |

Use `deliveryId` (also sent as the `Idempotency-Key` header) to ignore a repeated delivery.

### From code

With a key that has the `recover` permission:

- `POST /v1/jobs/:id/retry`, `/cancel` and `/replay` act on jobs by your own id.
- `POST /v1/jobs` submits a job for DeadLetter to run through your agent or webhook.

See the [API reference](https://deadletter.onrender.com/docs/api).

## Options

| Option            | Default                               | Meaning                                                                                                       |
| ----------------- | ------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `apiKey`          | `DEADLETTER_API_KEY`                  | Project API key (`dl_live_…`)                                                                                 |
| `baseUrl`         | `DEADLETTER_URL` or the hosted server | Must be https, except for `localhost`                                                                         |
| `flushIntervalMs` | `1000`                                | How often buffered events are sent                                                                            |
| `maxBatchSize`    | `100`                                 | Events per request (the server's maximum)                                                                     |
| `maxBatchBytes`   | `524288`                              | Bytes per request; halved automatically if the server says 413                                                |
| `maxBufferSize`   | `10000`                               | Events kept while the server is unreachable; newer ones are dropped                                           |
| `timeoutMs`       | `10000`                               | Per-request timeout                                                                                           |
| `maxRetries`      | `5`                                   | Retries for network errors, 408, 429 and 5xx (honours `Retry-After`)                                          |
| `redactKeys`      | `[]`                                  | Extra field names to redact (on top of password, token, secret, apiKey, authorization, cookie, card numbers…) |
| `enabled`         | `true`                                | `false` turns every call into a no-op (for tests)                                                             |
| `flushOnExit`     | `true`                                | Send what is buffered when the process is about to exit                                                       |
| `logger`          | `console`                             | Receives warnings; never API keys or payloads                                                                 |

## Checking your setup

```js
const info = await dl.verify(); // throws DeadLetterError (code UNAUTHENTICATED, …) for a bad key
console.log(info.project.name, info.limits.jobsToday, '/', info.limits.jobsPerDay);
```

`dl.stats()` returns counters: `buffered`, `accepted`, `duplicates`, `rejected`, `dropped` and `failedRequests`.

## What happens when things go wrong

| Situation                        | What the SDK does                                                                             |
| -------------------------------- | --------------------------------------------------------------------------------------------- |
| Network error, 5xx, 429          | Retries with exponential backoff, then keeps the events and tries again on the next flush     |
| Invalid or revoked key (401/403) | Logs one error and stops reporting; your app keeps running normally                           |
| One event invalid or over quota  | The rest of the batch is accepted; the rejection is logged (at most once a minute per reason) |
| Process exits                    | `shutdown()` (or the automatic exit flush) sends what is left, waiting at most 10 s           |

See the [changelog](./CHANGELOG.md) for what changed in each version.
