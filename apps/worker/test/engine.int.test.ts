import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { createDb } from '@deadletter/db';
import { createPolicy, reconcileDispatches, submitManagedJob } from '@deadletter/core';
import { closeRedis, createLogger, createRedis } from '@deadletter/runtime';
import {
  KEY,
  actor,
  configurePush,
  engineProject,
  failedJob,
  webhookServer,
} from '../../../packages/core/test/engine-fixtures';
import { resetDb } from '../../../packages/core/test/fixtures';
import { startWorker, type RunningWorker } from '../src/worker';

/**
 * The real worker on real Postgres and Redis: outbox → BullMQ → executor → webhook. These are the failure scenarios
 * the recovery engine must survive: Redis losing its data, restarts with retries pending, several workers at once and
 * a graceful shutdown in the middle of a delivery.
 */
const logger = createLogger({ service: 'worker-engine-test', level: 'silent' });
const db = createDb({ url: process.env.DATABASE_URL!, poolMax: 10 });
const redis = createRedis({ url: process.env.REDIS_URL!, name: 'engine-test', logger, role: 'queue' });
const running = new Set<RunningWorker>();

async function worker() {
  const w = await startWorker({
    db,
    redisUrl: process.env.REDIS_URL!,
    logger,
    version: 'test',
    engine: { encryptionKey: KEY.toString('base64'), webhookTimeoutMs: 5_000, allowPrivateNetworks: true },
  });
  running.add(w);
  return w;
}
async function stop(w: RunningWorker) {
  running.delete(w);
  await w.stop();
}

const waitFor = async (check: () => Promise<boolean>, timeoutMs = 15_000) => {
  const end = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out waiting for condition');
    await new Promise((r) => setTimeout(r, 100));
  }
};
const statusOf = async (id: string) => (await db.job.findUniqueOrThrow({ where: { id } })).status;

beforeEach(async () => {
  await Promise.all([...running].map(stop));
  await resetDb(db);
  await redis.flushdb();
});
afterAll(async () => {
  await Promise.all([...running].map(stop));
  await closeRedis(redis);
  await db.$disconnect();
});

describe('worker engine (real BullMQ)', () => {
  it('raises an alert when a reported job dead-letters (outbox → alert check → in-app inbox)', async () => {
    const { project, ctx } = await engineProject(db);
    await db.alertRule.create({
      data: {
        projectId: project.id,
        name: 'Out of retries',
        type: 'RETRY_EXHAUSTION',
        threshold: 1,
        windowMinutes: 5,
        cooldownMinutes: 15,
      },
    });
    await worker();
    const job = await failedJob(db, ctx);
    await waitFor(async () => (await db.notification.count()) === 1);
    expect(await db.notification.findFirstOrThrow()).toMatchObject({
      projectId: project.id,
      link: expect.stringContaining(job.id),
    });
    expect(await db.alertDelivery.findFirstOrThrow()).toMatchObject({ channel: 'IN_APP', status: 'SENT' });
  });

  it('runs a submitted job through outbox, queue and webhook', async () => {
    const hook = await webhookServer(() => ({ status: 200, body: '{"ok":1}' }));
    try {
      const { project, scope } = await engineProject(db);
      scope.project = await configurePush(db, project.id, hook.url);
      await worker();
      const r = await submitManagedJob(db, actor, scope, { id: 'e2e', queue: 'q', name: 'n', payload: { a: 1 } });
      await waitFor(async () => (await statusOf(r.job.id)) === 'COMPLETED');
      expect(hook.deliveries).toHaveLength(1);
    } finally {
      await hook.close();
    }
  });

  it('survives Redis losing every queued message (FLUSHDB)', async () => {
    const hook = await webhookServer(() => ({ status: 200 }));
    try {
      const { project, scope, queue } = await engineProject(db);
      scope.project = await configurePush(db, project.id, hook.url);
      // Pause the DeadLetter queue so the message sits in Redis, then wipe Redis.
      const w = await worker();
      await db.queue.update({ where: { id: queue.id }, data: { paused: true } });
      const r = await submitManagedJob(db, actor, scope, { id: 'flush', queue: queue.name, name: 'n' });
      await waitFor(async () => (await db.outboxMessage.count({ where: { dispatchedAt: { not: null } } })) === 1);
      await stop(w);
      await redis.flushdb();
      await db.queue.update({ where: { id: queue.id }, data: { paused: false } });
      await worker();
      // Postgres still says the attempt is due; the reconciler (normally every 30 s) puts it back on the queue.
      expect(await reconcileDispatches(db, new Date(Date.now() + 120_000))).toBe(1);
      await waitFor(async () => (await statusOf(r.job.id)) === 'COMPLETED');
      expect(hook.deliveries).toHaveLength(1);
    } finally {
      await hook.close();
    }
  });

  it('keeps a delayed automatic retry across a worker restart', async () => {
    let calls = 0;
    const hook = await webhookServer(() => (++calls === 1 ? { status: 503 } : { status: 200 }));
    try {
      const { project, scope } = await engineProject(db);
      scope.project = await configurePush(db, project.id, hook.url);
      await createPolicy(db, actor as never, { project: scope.project, org: scope.org } as never, {
        name: 'slow retry',
        queueName: null,
        jobType: null,
        maxAttempts: 3,
        initialDelayMs: 1_500,
        maxDelayMs: 1_500,
        backoff: 'FIXED',
        jitter: 'NONE',
        retryableErrors: [],
        nonRetryableErrors: [],
        priority: 0,
        enabled: true,
      });
      const first = await worker();
      const r = await submitManagedJob(db, actor, scope, { id: 'restart', queue: 'q', name: 'n' });
      await waitFor(async () => (await statusOf(r.job.id)) === 'RETRYING');
      await stop(first); // the retry is due in 1.5 s, while no worker is running
      await new Promise((res) => setTimeout(res, 2_000));
      await worker();
      await waitFor(async () => (await statusOf(r.job.id)) === 'COMPLETED');
      const attempts = await db.jobAttempt.findMany({ where: { jobId: r.job.id }, orderBy: { attemptNumber: 'asc' } });
      expect(attempts.map((a) => [a.attemptNumber, a.status, a.trigger])).toEqual([
        [1, 'FAILED', 'INITIAL'],
        [2, 'SUCCEEDED', 'AUTO_RETRY'],
      ]);
    } finally {
      await hook.close();
    }
  });

  it('runs every attempt exactly once with several workers', async () => {
    const hook = await webhookServer(() => ({ status: 200, delayMs: 20 }));
    try {
      const { project, scope } = await engineProject(db);
      scope.project = await configurePush(db, project.id, hook.url);
      await Promise.all([worker(), worker(), worker()]);
      const jobs = await Promise.all(
        Array.from({ length: 20 }, (_, i) =>
          submitManagedJob(db, actor, scope, { id: `c-${i}`, queue: 'q', name: 'n' }),
        ),
      );
      await waitFor(async () => (await db.job.count({ where: { status: 'COMPLETED' } })) === jobs.length, 30_000);
      const perJob = new Map<string, number>();
      for (const d of hook.deliveries) {
        const id = String(d.headers['x-deadletter-delivery']);
        perJob.set(id, (perJob.get(id) ?? 0) + 1);
      }
      expect(perJob.size).toBe(jobs.length);
      expect([...perJob.values()].every((n) => n === 1)).toBe(true);
    } finally {
      await hook.close();
    }
  });

  it('finishes an in-flight delivery on graceful shutdown', async () => {
    const hook = await webhookServer(() => ({ status: 200, delayMs: 800 }));
    try {
      const { project, scope } = await engineProject(db);
      scope.project = await configurePush(db, project.id, hook.url);
      const w = await worker();
      const r = await submitManagedJob(db, actor, scope, { id: 'drain', queue: 'q', name: 'n' });
      await waitFor(async () => (await statusOf(r.job.id)) === 'PROCESSING');
      await stop(w); // waits for the webhook to answer
      expect(await statusOf(r.job.id)).toBe('COMPLETED');
    } finally {
      await hook.close();
    }
  });

  it('respects a queue concurrency of 1 across workers', async () => {
    let active = 0;
    let peak = 0;
    const hook = await webhookServer(() => {
      peak = Math.max(peak, ++active);
      setTimeout(() => active--, 150);
      return { status: 200, delayMs: 150 };
    });
    try {
      const { project, scope, queue } = await engineProject(db);
      scope.project = await configurePush(db, project.id, hook.url);
      await db.queue.update({ where: { id: queue.id }, data: { concurrency: 1 } });
      await Promise.all([worker(), worker()]);
      await Promise.all(
        [1, 2, 3, 4].map((i) => submitManagedJob(db, actor, scope, { id: `one-${i}`, queue: queue.name, name: 'n' })),
      );
      await waitFor(async () => (await db.job.count({ where: { status: 'COMPLETED' } })) === 4, 30_000);
      expect(peak).toBe(1);
    } finally {
      await hook.close();
    }
  });
});
