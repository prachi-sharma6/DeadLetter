import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Queue, UnrecoverableError, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { createTestApp, projectWithKey, type TestApp } from '../../../apps/api/test/harness';
import { DeadLetter, bullJobId, instrumentBullMQ } from '../src';

/**
 * End to end: a real BullMQ worker on Redis, instrumented with the SDK, reporting over HTTP to the real API backed by
 * the test database. This is the path a customer's app takes.
 */
let t: TestApp;
let server: Server;
let baseUrl: string;
const connection: ConnectionOptions = { url: process.env.REDIS_URL! };
const queueName = `sdk-it-${Date.now().toString(36)}`;
const prefix = 'dl:test:bull';

beforeAll(async () => {
  t = await createTestApp({ email: 'disabled' });
  await t.reset();
  server = t.app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await t.close();
});

async function waitUntilSettled(queue: Queue, total: number) {
  const deadline = Date.now() + 15_000;
  for (;;) {
    const c = await queue.getJobCounts('completed', 'failed', 'waiting', 'delayed', 'active');
    if (c.completed! + c.failed! === total && !c.waiting && !c.delayed && !c.active) return;
    if (Date.now() > deadline) throw new Error(`jobs did not settle: ${JSON.stringify(c)}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe('instrumentBullMQ against the real API', () => {
  it('reports successes, retries, exhausted retries and permanent failures', async () => {
    const { key, api } = await projectWithKey(t);
    const dl = new DeadLetter({ apiKey: key, baseUrl, flushOnExit: false, flushIntervalMs: 200 });
    expect((await dl.verify()).key.scopes).toContain('jobs:write');

    const queue = new Queue(queueName, { connection, prefix });
    const worker = new Worker(
      queueName,
      (job: Job) =>
        Promise.resolve().then(() => {
          if (job.name === 'flaky' && job.attemptsMade === 0) throw new Error('first attempt fails');
          if (job.name === 'broken') throw new TypeError('always broken');
          if (job.name === 'fatal') throw new UnrecoverableError('bad input');
          return { done: true };
        }),
      { connection, prefix, concurrency: 4 },
    );
    const detach = instrumentBullMQ(dl, worker, { captureResult: true, workerId: 'it-worker' });
    try {
      const opts = { attempts: 2, backoff: { type: 'fixed', delay: 50 } };
      const jobs = await Promise.all([
        queue.add('ok', { to: 'a@example.com', password: 'hunter2' }, opts),
        queue.add('flaky', { n: 1 }, opts),
        queue.add('broken', { n: 2 }, opts),
        queue.add('fatal', { n: 3 }, opts),
      ]);
      await waitUntilSettled(queue, 4);
      await dl.flush();

      const view = async (job: Job) => {
        const res = await api.get(`/v1/jobs/${encodeURIComponent(bullJobId(job as never))}`);
        expect(res.status).toBe(200);
        return res.body.data;
      };
      const [ok, flaky, broken, fatal] = await Promise.all(jobs.map(view));

      expect(ok).toMatchObject({ status: 'COMPLETED', queue: queueName, name: 'ok', attemptCount: 1, maxAttempts: 2 });
      expect(flaky).toMatchObject({ status: 'COMPLETED', attemptCount: 2 });
      expect(flaky.attempts.map((a: { status: string }) => a.status)).toEqual(['FAILED', 'SUCCEEDED']);
      expect(broken).toMatchObject({ status: 'DEAD_LETTER', attemptCount: 2, lastError: { type: 'TypeError' } });
      expect(fatal).toMatchObject({ status: 'FAILED', attemptCount: 1, lastError: { type: 'UnrecoverableError' } });

      const row = await t.db.job.findUniqueOrThrow({
        where: { id: ok.id },
        include: { payload: true, attempts: true },
      });
      expect(row.payload?.data).toEqual({ to: 'a@example.com', password: '[REDACTED]' });
      expect(row.payload?.result).toEqual({ done: true });
      expect(row.attempts[0]?.workerId).toBe('it-worker');
      expect(row.metadata).toMatchObject({ bullmqJobId: jobs[0].id });

      // Re-reporting the same jobs (e.g. a restarted worker replaying events) is de-duplicated by event id.
      const before = await t.db.jobEvent.count();
      const stats = dl.stats();
      expect(stats).toMatchObject({ rejected: 0, dropped: 0, buffered: 0 });
      worker.emit('completed', jobs[0] as never, { done: true }, 'active');
      await dl.flush();
      expect(await t.db.jobEvent.count()).toBe(before);
      expect(dl.stats().duplicates).toBe(stats.duplicates + 1);
    } finally {
      detach();
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
      await dl.shutdown();
    }
  });
});
