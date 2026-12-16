import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import net, { type AddressInfo, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { encryptSecret } from '@deadletter/core';
import { createTestApp, projectWithKey, type TestApp } from './harness';

/**
 * Chaos checks (npm run test:chaos). Real worker processes, a real API, and a fault proxy in front of Postgres and
 * Redis that can cut every connection at once, like a database restart or a network outage. Each scenario then checks
 * that no event and no recovery attempt was lost:
 *   1. a worker is killed (SIGKILL) while it delivers a retry: another worker takes over and the job completes;
 *   2. Redis goes away for a while: ingestion keeps working, retries wait in the outbox and run afterwards;
 *   3. Postgres goes away for a while: reports fail with 5xx and are sent again (like the SDK), workers reconnect,
 *      and every event and retry ends up applied exactly once.
 */

// ---------- fault proxy ----------
class FaultProxy {
  private server!: net.Server;
  private readonly sockets = new Set<Socket>();
  private down = false;
  port = 0;
  constructor(
    private readonly host: string,
    private readonly targetPort: number,
  ) {}
  async start() {
    this.server = net.createServer((client) => {
      if (this.down) return client.destroy();
      const upstream = net.connect(this.targetPort, this.host);
      for (const s of [client, upstream]) {
        this.sockets.add(s);
        s.on('close', () => this.sockets.delete(s));
        s.on('error', () => undefined);
      }
      client.pipe(upstream).pipe(client);
      client.on('close', () => upstream.destroy());
      upstream.on('close', () => client.destroy());
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as AddressInfo).port;
    return this;
  }
  /** Drop every open connection and refuse new ones, as if the server restarted and stayed down. */
  cut() {
    this.down = true;
    for (const s of this.sockets) s.destroy();
  }
  restore() {
    this.down = false;
  }
  close() {
    this.cut();
    return new Promise<void>((r) => this.server.close(() => r()));
  }
  /** The same URL, pointing at this proxy. */
  url(original: string) {
    const u = new URL(original);
    u.hostname = '127.0.0.1';
    u.port = String(this.port);
    return u.toString();
  }
}

// ---------- webhook receiver ----------
type Answer = 'ok' | 'hang';
function webhook(answer: () => Answer) {
  const deliveries: { jobExternalId: string; attempt: number }[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const parsed = JSON.parse(body) as { job: { externalId: string }; attempt: number };
      deliveries.push({ jobExternalId: parsed.job.externalId, attempt: parsed.attempt });
      if (answer() === 'hang') return; // never answers: the worker is busy delivering when it is killed
      res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
    });
  });
  return {
    deliveries,
    listen: () =>
      new Promise<string>((r) =>
        server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`)),
      ),
    close: () => {
      server.closeAllConnections();
      return new Promise<void>((r) => server.close(() => r()));
    },
  };
}

// ---------- worker processes ----------
const ENC_KEY = randomBytes(32).toString('base64');
const workers = new Set<ChildProcess>();
function startWorkerProcess(env: { DATABASE_URL: string; REDIS_URL: string }) {
  const child = spawn(process.execPath, ['--import', 'tsx', 'apps/worker/src/main.ts'], {
    env: {
      ...process.env,
      ...env,
      NODE_ENV: 'test',
      LOG_LEVEL: process.env.CHAOS_LOG ? 'info' : 'warn',
      APP_ENCRYPTION_KEY: ENC_KEY,
      WEBHOOK_TIMEOUT_MS: '3000', // long enough to kill the worker while it waits for the hanging webhook
      WEBHOOK_ALLOW_PRIVATE_NETWORKS: 'true',
      WORKER_CONCURRENCY: '4',
    },
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  workers.add(child);
  child.on('exit', () => workers.delete(child));
  return child;
}
/** Each scenario can run on its own: start a worker if none is running. */
const ensureWorker = async () => {
  if (workers.size > 0) return;
  const since = Date.now();
  startWorkerProcess(urls);
  // Wait for its first heartbeat (a worker that cannot reach the database at start exits, for its supervisor to restart).
  await expect
    .poll(() => t.redis.zcount('dl:workers', since, '+inf'), { timeout: 30_000, interval: 250 })
    .toBeGreaterThanOrEqual(1);
};
const killed = (child: ChildProcess) =>
  new Promise<void>((r) => (child.exitCode !== null ? r() : child.once('exit', () => r())));

// ---------- setup ----------
let t: TestApp;
let pg: FaultProxy;
let redis: FaultProxy;
let urls: { DATABASE_URL: string; REDIS_URL: string };
let p: Awaited<ReturnType<typeof projectWithKey>>;
let hook: ReturnType<typeof webhook>;
let mode: Answer = 'ok';

beforeAll(async () => {
  const db = new URL(process.env.DATABASE_URL!);
  const rd = new URL(process.env.REDIS_URL!);
  pg = await new FaultProxy(db.hostname, Number(db.port || 5432)).start();
  redis = await new FaultProxy(rd.hostname, Number(rd.port || 6379)).start();
  urls = { DATABASE_URL: pg.url(process.env.DATABASE_URL!), REDIS_URL: redis.url(process.env.REDIS_URL!) };
  t = await createTestApp({ email: 'disabled', env: { ...urls, APP_ENCRYPTION_KEY: ENC_KEY } });
  await t.reset();
  await t.redis.flushdb();
  p = await projectWithKey(t, ['jobs:write', 'jobs:read', 'recover']);

  hook = webhook(() => mode);
  const hookUrl = await hook.listen();
  await t.db.project.update({
    where: { id: p.project.id },
    data: {
      recoveryMode: 'PUSH',
      webhookUrl: hookUrl,
      webhookSecretEnc: encryptSecret('whsec_chaos', Buffer.from(ENC_KEY, 'base64'), p.project.id),
    },
  });
  // Fast, generous retries, so a lost attempt is retried within seconds.
  await t.db.retryPolicy.create({
    data: { projectId: p.project.id, name: 'chaos', maxAttempts: 20, initialDelayMs: 500, maxDelayMs: 1_000 },
  });
}, 60_000);

afterAll(async () => {
  for (const w of workers) w.kill('SIGKILL');
  await hook?.close();
  await t?.close();
  await pg?.close();
  await redis?.close();
});

/** Report a job that failed for good, as the customer's runtime would. */
async function failedJob(externalId: string) {
  const job = { id: externalId, queue: 'chaos', name: 'deliver' };
  const res = await p.api.post('/v1/events/batch').send({
    events: [
      { id: `${externalId}-q`, type: 'job.enqueued', job, payload: { n: 1 } },
      {
        id: `${externalId}-f`,
        type: 'job.failed',
        job,
        attempt: 1,
        retryable: true,
        error: { type: 'E', message: 'x' },
      },
    ],
  });
  expect(res.status).toBe(200);
}
const jobStatus = async (externalId: string) =>
  (await t.db.job.findFirst({ where: { projectId: p.project.id, externalId }, select: { status: true } }))?.status;

/** Like the SDK: send again on network errors and 5xx/429/503 until accepted. */
async function sendUntilAccepted(events: object[]) {
  for (let attempt = 1; attempt <= 120; attempt++) {
    const res = await p.api
      .post('/v1/events/batch')
      .send({ events })
      .catch(() => null);
    if (res?.status === 200) return attempt;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error('events were never accepted');
}

describe('chaos', () => {
  it('a worker killed mid-delivery: another worker takes over and the retry completes', async () => {
    const victim = startWorkerProcess(urls);
    await failedJob('kill-1');
    mode = 'hang';
    expect((await p.api.post('/v1/jobs/kill-1/retry').send({ idempotencyKey: 'kill-1' })).status).toBe(202);
    await expect.poll(() => hook.deliveries.length, { timeout: 20_000 }).toBeGreaterThanOrEqual(1);
    expect(await jobStatus('kill-1')).toBe('PROCESSING');

    victim.kill('SIGKILL'); // no graceful shutdown: its queue lock and heartbeat are left behind
    await killed(victim);
    mode = 'ok';
    startWorkerProcess(urls);

    // The queue lock expires (webhook timeout + 30 s), the new worker finds the attempt orphaned, counts it as
    // WorkerLost and the retry policy schedules the next attempt, which completes.
    await expect.poll(() => jobStatus('kill-1'), { timeout: 150_000, interval: 1_000 }).toBe('COMPLETED');
    const attempts = await t.db.jobAttempt.findMany({
      where: { job: { externalId: 'kill-1', projectId: p.project.id } },
      orderBy: { attemptNumber: 'asc' },
      select: { attemptNumber: true, status: true, errorType: true },
    });
    expect(attempts.map((a) => [a.attemptNumber, a.status, a.errorType])).toEqual([
      [1, 'FAILED', 'E'],
      [2, 'FAILED', 'WorkerLost'],
      [3, 'SUCCEEDED', null],
    ]);
  }, 180_000);

  it('Redis down: ingestion keeps working, retries wait in the outbox and run when Redis is back', async () => {
    await ensureWorker();
    const ids = ['redis-1', 'redis-2', 'redis-3'];
    for (const id of ids) await failedJob(id);
    redis.cut();
    try {
      // Reporting and retrying only need Postgres (the API's rate limiter falls back to memory).
      const during = await p.api
        .post('/v1/events')
        .send({ type: 'job.enqueued', job: { id: 'redis-new', queue: 'chaos', name: 'n' } });
      expect(during.status).toBe(200);
      for (const id of ids) {
        expect((await p.api.post(`/v1/jobs/${id}/retry`).send({ idempotencyKey: id })).status).toBe(202);
      }
      await new Promise((r) => setTimeout(r, 5_000));
      for (const id of ids) expect(await jobStatus(id)).toBe('RETRYING'); // waiting, not lost
      expect(
        await t.db.outboxMessage.count({ where: { dispatchedAt: null, topic: 'attempt.dispatch' } }),
      ).toBeGreaterThanOrEqual(3);
    } finally {
      redis.restore();
    }
    for (const id of ids) {
      await expect.poll(() => jobStatus(id), { timeout: 60_000, interval: 500 }).toBe('COMPLETED');
    }
    expect((await request(t.app).get('/api/health')).body.checks.redis.ok).toBe(true);
  }, 120_000);

  it('Postgres down: reports are sent again until accepted, workers reconnect, nothing is lost or doubled', async () => {
    await ensureWorker();
    const ids = ['pg-1', 'pg-2'];
    for (const id of ids) await failedJob(id);
    for (const id of ids) {
      expect((await p.api.post(`/v1/jobs/${id}/retry`).send({ idempotencyKey: id })).status).toBe(202);
    }
    pg.cut();
    const outage = setTimeout(() => pg.restore(), 8_000);
    try {
      // Reports made during the outage: the API answers 5xx (never hangs), the client sends them again.
      const res = await p.api
        .post('/v1/events')
        .send({ type: 'job.enqueued', job: { id: 'pg-probe', queue: 'chaos', name: 'n' } })
        .catch(() => null);
      expect(res === null || res.status >= 500).toBe(true);
      const health = await request(t.app).get('/api/health');
      expect(health.status).toBe(503);

      const events = Array.from({ length: 50 }, (_, i) => ({
        id: `pg-ev-${i}`,
        type: 'job.enqueued',
        job: { id: `pg-job-${i}`, queue: 'chaos', name: 'n' },
      }));
      const tries = await sendUntilAccepted(events);
      expect(tries).toBeGreaterThan(1); // it really had to wait for the database
      await sendUntilAccepted(events); // and sending again changes nothing
    } finally {
      clearTimeout(outage);
      pg.restore();
    }
    expect(await t.db.job.count({ where: { projectId: p.project.id, externalId: { startsWith: 'pg-job-' } } })).toBe(
      50,
    );
    expect(
      await t.db.jobEvent.count({ where: { projectId: p.project.id, clientEventId: { startsWith: 'pg-ev-' } } }),
    ).toBe(50);
    for (const id of ids) {
      await expect.poll(() => jobStatus(id), { timeout: 60_000, interval: 500 }).toBe('COMPLETED');
    }
    // Each retry was delivered and recorded exactly once.
    const succeeded = await t.db.jobAttempt.count({
      where: { status: 'SUCCEEDED', job: { projectId: p.project.id, externalId: { in: ids } } },
    });
    expect(succeeded).toBe(ids.length);
    expect((await request(t.app).get('/api/health')).status).toBe(200);
  }, 120_000);
});
