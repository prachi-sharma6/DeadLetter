// A small BullMQ app instrumented with DeadLetter.
//  1. It enqueues a mix of jobs: some succeed, one needs a retry, one exhausts its retries (dead letter), and one
//     fails permanently. Then it prints what DeadLetter recorded.
//  2. Recovery: it "fixes the bug", asks DeadLetter to retry the dead-lettered job, and the DeadLetter agent running in
//     this process re-runs the original BullMQ job in place (pull mode: no webhook or open port needed).
//
//   DEADLETTER_API_KEY=dl_live_…  REDIS_URL=redis://localhost:6379  npm start
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { DeadLetter, bullJobId, bullmqRetryHandler, instrumentBullMQ } from '@deadletter/sdk';

const connection = { url: process.env.REDIS_URL ?? 'redis://localhost:6379', maxRetriesPerRequest: null };
const queueName = process.env.QUEUE ?? 'example-emails';

// Reads DEADLETTER_API_KEY (and optionally DEADLETTER_URL) from the environment.
const dl = new DeadLetter();
const info = await dl.verify();
console.log(`Reporting to DeadLetter project "${info.project.name}" (${dl.baseUrl})`);

let templateFixed = false; // flipped in step 2, as if a bug fix were deployed
const queue = new Queue(queueName, { connection });
const worker = new Worker(
  queueName,
  async (job) => {
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 150)); // pretend to work
    if (job.data.kind === 'flaky' && job.attemptsMade === 0) throw new Error('SMTP connection reset');
    if (job.data.kind === 'broken' && !templateFixed) throw new TypeError(`Template "${job.data.template}" not found`);
    if (job.data.kind === 'invalid') throw new UnrecoverableError('Recipient address is invalid');
    return { messageId: `msg-${job.id}` };
  },
  { connection, concurrency: 5 },
);
instrumentBullMQ(dl, worker);

// The agent runs DeadLetter retries in this process. For BullMQ jobs it retries the original job in place.
const agent = dl.agent({ waitSeconds: 5, handlers: { '*': bullmqRetryHandler(queue) } }).start();

const api = async (path, init = {}) => {
  const res = await fetch(`${dl.baseUrl}${path}`, {
    ...init,
    headers: { authorization: `Bearer ${process.env.DEADLETTER_API_KEY}`, 'content-type': 'application/json' },
  });
  return res.json();
};
const show = (j) =>
  `  ${j.name.padEnd(13)} ${j.status.padEnd(11)} attempts=${j.attemptCount}` +
  (j.lastError && j.status !== 'COMPLETED' ? `  last error: ${j.lastError.type}: ${j.lastError.message}` : '');

const opts = { attempts: 3, backoff: { type: 'exponential', delay: 200 }, removeOnComplete: 100, removeOnFail: 100 };
const jobs = await queue.addBulk([
  ...[1, 2, 3].map((i) => ({ name: 'send-welcome', data: { kind: 'ok', to: `user${i}@example.com` }, opts })),
  { name: 'send-receipt', data: { kind: 'flaky', to: 'buyer@example.com', password: 'never-sent' }, opts },
  { name: 'send-digest', data: { kind: 'broken', template: 'weekly-v2' }, opts },
  { name: 'send-welcome', data: { kind: 'invalid', to: 'not-an-email' }, opts },
]);
console.log(`Enqueued ${jobs.length} jobs on "${queueName}"; processing…`);

// Wait until every job has finished: completed, or failed with no retry left.
const DONE = new Set(['completed', 'failed', 'unknown']); // unknown = already removed by removeOnComplete/Fail
while ((await Promise.all(jobs.map((j) => j.getState()))).some((state) => !DONE.has(state))) {
  await new Promise((r) => setTimeout(r, 200));
}
await dl.flush();

console.log('\n1. What DeadLetter recorded:');
for (const job of jobs) {
  const body = await api(`/v1/jobs/${encodeURIComponent(bullJobId(job))}`);
  console.log(body.data ? show(body.data) : `  ${job.name}: ${body.error?.code}`);
}

// Step 2: the template bug is fixed; retry the dead-lettered digest from DeadLetter.
templateFixed = true;
const digestId = encodeURIComponent(bullJobId(jobs[4]));
const retry = await api(`/v1/jobs/${digestId}/retry`, {
  method: 'POST',
  body: JSON.stringify({ note: 'template fixed' }),
});
if (retry.error) throw new Error(`retry refused: ${retry.error.code}: ${retry.error.message}`);
console.log(`\n2. Retry requested (attempt ${retry.data.operation.attemptNumber}); waiting for the agent to run it…`);
let digest;
for (let i = 0; i < 60; i++) {
  digest = (await api(`/v1/jobs/${digestId}`)).data;
  if (digest.status === 'COMPLETED' || digest.status === 'FAILED') break;
  await new Promise((r) => setTimeout(r, 1_000));
}
console.log(show(digest));

console.log('\nSDK stats:', dl.stats());

// Graceful shutdown: stop the agent and the worker, then send whatever is still buffered.
await agent.stop();
await worker.close();
await queue.close();
await dl.shutdown();
