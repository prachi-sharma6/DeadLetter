# Example: BullMQ app reporting to DeadLetter

A minimal BullMQ worker instrumented with [`@deadletter/sdk`](../../packages/sdk). It enqueues six email jobs:
three succeed, one fails once and succeeds on retry, one exhausts its retries (DEAD_LETTER), and one throws
`UnrecoverableError` (FAILED). Then it prints what DeadLetter recorded for each job.

## Run it

You need Redis and a DeadLetter API key (Dashboard → your project → API keys).

```bash
# from the repository root
npm install
npm run build -w @deadletter/sdk        # not needed once you install the SDK from npm

cd examples/bullmq-app
DEADLETTER_API_KEY=dl_live_… REDIS_URL=redis://localhost:6379 npm start
```

On Windows PowerShell set the variables first: `$env:DEADLETTER_API_KEY="dl_live_…"`. You can also put them in a
`.env` file next to `index.js` (it is git-ignored). To report to a local API instead of the hosted one, set
`DEADLETTER_URL=http://localhost:4000`.

Expected output:

```text
Reporting to DeadLetter project "My project" (https://deadletter.onrender.com)
Enqueued 6 jobs on "example-emails"; processing…

What DeadLetter recorded:
  send-welcome  COMPLETED   attempts=1
  send-welcome  COMPLETED   attempts=1
  send-welcome  COMPLETED   attempts=1
  send-receipt  COMPLETED   attempts=2  last error: Error: SMTP connection reset
  send-digest   DEAD_LETTER attempts=3  last error: TypeError: Template "weekly-v2" not found
  send-welcome  FAILED      attempts=1  last error: UnrecoverableError: Recipient address is invalid
```

The `password` in one job's data is stored as `[REDACTED]`: the SDK redacts sensitive keys before anything leaves
your process.
