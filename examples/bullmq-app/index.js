// A small BullMQ app instrumented with DeadLetter. It enqueues a mix of jobs (some succeed, one needs a retry, one
// exhausts its retries, one fails permanently), waits for them, and prints what DeadLetter recorded.
//
//   DEADLETTER_API_KEY=dl_live_…  REDIS_URL=redis://localhost:6379  npm start
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { DeadLetter, bullJobId, instrumentBullMQ } from '@deadletter/sdk';

const connection = { url: process.env.REDIS_URL ?? 'redis://localhost:6379', maxRetriesPerRequest: null };
const queueName = process.env.QUEUE ?? 'example-emails';

// Reads DEADLETTER_API_KEY (and optionally DEADLETTER_URL) from the environment.
const dl = new DeadLetter();
const info = await dl.verify();
console.log(`Reporting to DeadLetter project "${info.project.name}" (${dl.baseUrl})`);

const queue = new Queue(queueName, { connection });
const worker = new Worker(
  queueName,
  async (job) => {
    await new Promise((r) => setTimeout(r, 50 + Math.random() * 150)); // pretend to work
    if (job.data.kind === 'flaky' && job.attemptsMade === 0) throw new Error('SMTP connection reset');
    if (job.data.kind === 'broken') throw new TypeError(`Template "${job.data.template}" not found`);
    if (job.data.kind === 'invalid') throw new UnrecoverableError('Recipient address is invalid');
    return { messageId: `msg-${job.id}` };
  },
  { connection, concurrency: 5 },
);
instrumentBullMQ(dl, worker);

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
console.log('\nWhat DeadLetter recorded:');
for (const job of jobs) {
  const res = await fetch(`${dl.baseUrl}/v1/jobs/${encodeURIComponent(bullJobId(job))}`, {
    headers: { authorization: `Bearer ${process.env.DEADLETTER_API_KEY}` },
  });
  const body = await res.json();
  const j = body.data;
  console.log(
    j
      ? `  ${j.name.padEnd(13)} ${j.status.padEnd(11)} attempts=${j.attemptCount}${j.lastError ? `  last error: ${j.lastError.type}: ${j.lastError.message}` : ''}`
      : `  ${job.name}: ${body.error?.code}`,
  );
}
console.log('\nSDK stats:', dl.stats());

// Graceful shutdown: stop taking jobs, then send whatever is still buffered.
await worker.close();
await queue.close();
await dl.shutdown();
