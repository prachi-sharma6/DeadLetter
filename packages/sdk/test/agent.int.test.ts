import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Queue, Worker, type ConnectionOptions, type Job } from 'bullmq';
import { expireCommands } from '@deadletter/core';
import { startWorker, type RunningWorker } from '@deadletter/worker';
import { createTestApp, projectWithKey, type TestApp } from '../../../apps/api/test/harness';
import { DeadLetter, bullmqRetryHandler, instrumentBullMQ } from '../src';

/**
 * Pull mode end to end: a retry requested in the console reaches the SDK agent through the real worker and API, the
 * agent runs it in-process, and the result flows back through ingestion.
 */
let t: TestApp;
let server: Server;
let baseUrl: string;
let engine: RunningWorker;
const clients: DeadLetter[] = [];

beforeAll(async () => {
  t = await createTestApp({ email: 'disabled' });
  server = t.app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
beforeEach(async () => {
  await engine?.stop();
  await t.reset();
  engine = await startWorker({ db: t.db, redisUrl: process.env.REDIS_URL!, logger: t.logger, version: 'test' });
});
afterAll(async () => {
  await Promise.all(clients.map((c) => c.shutdown(1_000)));
  await engine?.stop();
  await new Promise((r) => server.close(r));
  await t.close();
});

const client = (key: string) => {
  const dl = new DeadLetter({ apiKey: key, baseUrl, flushOnExit: false, flushIntervalMs: 100 });
  clients.push(dl);
  return dl;
};
const waitFor = async (check: () => Promise<boolean>, timeoutMs = 20_000) => {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 100));
  }
};
const statusOf = async (externalId: string) => (await t.db.job.findFirst({ where: { externalId } }))?.status;
/** How many "Attempt n started" lines each attempt has in the job's timeline. */
const startsPerAttempt = async (jobId: string) => {
  const rows = await t.db.jobEvent.findMany({ where: { jobId, type: 'job.started' }, select: { attemptNumber: true } });
  const counts: Record<number, number> = {};
  for (const r of rows) counts[r.attemptNumber!] = (counts[r.attemptNumber!] ?? 0) + 1;
  return counts;
};

async function failedReportedJob(dl: DeadLetter, id: string, name = 'send') {
  const job = { id, queue: 'emails', name };
  dl.report({ type: 'job.enqueued', job, payload: { to: 'a@example.com' } });
  dl.report({ type: 'job.failed', job, attempt: 1, error: { type: 'SmtpError', message: 'reset' } });
  await dl.flush();
  return (await t.db.job.findFirstOrThrow({ where: { externalId: id } })).id;
}

describe('SDK agent (pull mode)', () => {
  it('runs a manual retry in-process; the policy retries the agent’s failure; the job completes', async () => {
    const p = await projectWithKey(t);
    const dl = client(p.key);
    const jobId = await failedReportedJob(dl, 'agent-1');
    const seen: unknown[] = [];
    let calls = 0;
    const agent = dl
      .agent({
        waitSeconds: 1,
        handlers: {
          send: (payload, ctx) => {
            seen.push([payload, ctx.attempt, ctx.trigger]);
            ctx.log('sending again');
            if (++calls === 1) throw new TypeError('still broken');
          },
        },
      })
      .start();
    try {
      const res = await p.owner.client.post(`/api/projects/${p.project.id}/jobs/${jobId}/retry`).send({});
      expect(res.status).toBe(202);
      await waitFor(async () => (await statusOf('agent-1')) === 'COMPLETED');
    } finally {
      await agent.stop();
    }
    expect(seen).toEqual([
      [{ to: 'a@example.com' }, 2, 'MANUAL_RETRY'],
      [{ to: 'a@example.com' }, 3, 'AUTO_RETRY'], // the default policy retried the agent's failure
    ]);
    const attempts = await t.db.jobAttempt.findMany({ where: { jobId }, orderBy: { attemptNumber: 'asc' } });
    expect(attempts.map((a) => [a.attemptNumber, a.trigger, a.status])).toEqual([
      [1, 'INITIAL', 'FAILED'],
      [2, 'MANUAL_RETRY', 'FAILED'],
      [3, 'AUTO_RETRY', 'SUCCEEDED'],
    ]);
    expect(await t.db.jobEvent.count({ where: { jobId, type: 'job.log', message: 'sending again' } })).toBe(2);
    expect(await startsPerAttempt(jobId)).toEqual({ 2: 1, 3: 1 }); // attempt 1 was reported without a start
  });

  it('shows a long-running handler as started while it still runs', async () => {
    const p = await projectWithKey(t);
    const dl = client(p.key);
    const jobId = await failedReportedJob(dl, 'agent-slow');
    const agent = dl
      .agent({
        waitSeconds: 1,
        handlers: {
          // Finishes only once DeadLetter shows the attempt running: the start must not wait for the result.
          send: () => waitFor(async () => (await statusOf('agent-slow')) === 'PROCESSING'),
        },
      })
      .start();
    try {
      await p.owner.client.post(`/api/projects/${p.project.id}/jobs/${jobId}/retry`).send({});
      await waitFor(async () => (await statusOf('agent-slow')) === 'COMPLETED');
    } finally {
      await agent.stop();
    }
    expect(await startsPerAttempt(jobId)).toEqual({ 2: 1 });
  });

  it('fails the attempt for good when no handler matches', async () => {
    const p = await projectWithKey(t);
    const dl = client(p.key);
    const jobId = await failedReportedJob(dl, 'agent-2', 'unknown-job');
    const agent = dl.agent({ waitSeconds: 1, handlers: { other: () => undefined } }).start();
    try {
      await p.owner.client.post(`/api/projects/${p.project.id}/jobs/${jobId}/retry`).send({});
      await waitFor(async () => (await statusOf('agent-2')) === 'FAILED');
    } finally {
      await agent.stop();
    }
    expect((await t.db.job.findUniqueOrThrow({ where: { id: jobId } })).lastErrorType).toBe('NoHandler');
  });

  it('hands a command to another agent when the first one disappears', async () => {
    const p = await projectWithKey(t);
    const dl = client(p.key);
    const jobId = await failedReportedJob(dl, 'agent-3');
    let release!: () => void;
    const stuck = dl
      .agent({
        agentId: 'crashing',
        waitSeconds: 1,
        leaseRenewMs: 3_600_000, // a crashed process renews nothing
        handlers: { send: () => new Promise<void>((r) => (release = r)) },
      })
      .start();
    await p.owner.client.post(`/api/projects/${p.project.id}/jobs/${jobId}/retry`).send({});
    await waitFor(async () => (await t.db.agentCommand.count({ where: { status: 'LEASED' } })) === 1);
    // Its lease runs out (normally 60 s); the leader worker returns the command to the queue.
    await t.db.agentCommand.updateMany({ data: { leaseUntil: new Date(Date.now() - 1) } });
    expect(await expireCommands(t.db)).toMatchObject({ requeued: 1 });
    const healthy = dl.agent({ agentId: 'healthy', waitSeconds: 1, handlers: { send: () => undefined } }).start();
    try {
      await waitFor(async () => (await statusOf('agent-3')) === 'COMPLETED');
    } finally {
      release();
      await Promise.all([stuck.stop(), healthy.stop()]);
    }
    const cmd = await t.db.agentCommand.findFirstOrThrow({ where: { jobId } });
    expect(cmd).toMatchObject({ status: 'DONE', leaseOwner: 'healthy', deliveries: 2 });
  });

  it('retries the original BullMQ job in place with bullmqRetryHandler', async () => {
    const p = await projectWithKey(t);
    const dl = client(p.key);
    const connection = { url: process.env.REDIS_URL! } as ConnectionOptions;
    const name = `agent-bmq-${Date.now().toString(36)}`;
    const queue = new Queue(name, { connection, prefix: 'dl:test:bull' });
    let broken = true;
    const worker = new Worker(
      name,
      (job: Job) =>
        Promise.resolve().then(() => {
          if (broken) throw new Error(`template missing for ${job.name}`);
          return 'sent';
        }),
      { connection, prefix: 'dl:test:bull' },
    );
    instrumentBullMQ(dl, worker);
    const agent = dl.agent({ waitSeconds: 1, handlers: { '*': bullmqRetryHandler(queue) } }).start();
    try {
      const bull = await queue.add('send-receipt', { order: 7 }, { attempts: 1 });
      await waitFor(
        async () => (await t.db.job.findFirst({ where: { name: 'send-receipt' } }))?.status === 'DEAD_LETTER',
      );
      const job = await t.db.job.findFirstOrThrow({ where: { name: 'send-receipt' } });
      broken = false; // the bug is fixed; now retry from DeadLetter
      await p.owner.client.post(`/api/projects/${p.project.id}/jobs/${job.id}/retry`).send({});
      await waitFor(async () => (await statusOf(job.externalId)) === 'COMPLETED');
      expect(await bull.getState()).toBe('completed');
      const attempts = await t.db.jobAttempt.findMany({ where: { jobId: job.id }, orderBy: { attemptNumber: 'asc' } });
      expect(attempts.map((a) => [a.attemptNumber, a.trigger, a.status])).toEqual([
        [1, 'INITIAL', 'FAILED'],
        [2, 'MANUAL_RETRY', 'SUCCEEDED'],
      ]);
      // BullMQ reports the re-run's start; the agent that handed it over does not report it again.
      expect(await startsPerAttempt(job.id)).toEqual({ 1: 1, 2: 1 });
      // The agent acknowledges the command in its own request, which can land after the worker's completion event.
      await waitFor(
        async () => (await t.db.agentCommand.findFirstOrThrow({ where: { jobId: job.id } })).status === 'DONE',
      );
    } finally {
      await agent.stop();
      await worker.close();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });
});
