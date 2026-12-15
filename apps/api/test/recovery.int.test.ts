import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import { decryptSecret, runDispatchedAttempt, type AttemptMessage } from '@deadletter/core';
import { createTestApp, projectWithKey, type TestApp } from './harness';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ email: 'disabled' });
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const ENC_KEY = Buffer.alloc(32, 9).toString('base64');

/** Report a job that failed for good, through the public API. */
async function reportFailed(p: Awaited<ReturnType<typeof projectWithKey>>, id: string) {
  const job = { id, queue: 'emails', name: 'send' };
  await p.api.post('/v1/events/batch').send({
    events: [
      { type: 'job.enqueued', job, payload: { to: 'a@example.com' } },
      { type: 'job.failed', job, attempt: 1, error: { type: 'SmtpError', message: 'reset' } },
    ],
  });
  return (await t.db.job.findFirstOrThrow({ where: { externalId: id } })).id;
}

/** Run what the worker would: publish pending attempt messages to the executor once. */
async function runWorkerOnce() {
  const rows = await t.db.outboxMessage.findMany({ where: { dispatchedAt: null, topic: 'attempt.dispatch' } });
  await t.db.outboxMessage.updateMany({
    where: { id: { in: rows.map((r) => r.id) } },
    data: { dispatchedAt: new Date() },
  });
  for (const r of rows) {
    await runDispatchedAttempt(
      {
        db: t.db,
        workerId: 'w',
        webhookTimeoutMs: 1_000,
        isWorkerAlive: () => Promise.resolve(false),
      },
      r.payload as unknown as AttemptMessage,
    );
  }
}

describe('console recovery API', () => {
  it('lists and shows jobs, retries with an idempotency key, and records who did it', async () => {
    const p = await projectWithKey(t);
    const jobId = await reportFailed(p, 'order-1');
    const c = p.owner.client;

    const list = await c.get(`/api/projects/${p.project.id}/jobs?status=DEAD_LETTER,FAILED&q=order`);
    expect(list.body.data.items.map((j: { externalId: string }) => j.externalId)).toEqual(['order-1']);
    expect(list.body.data.nextCursor).toBeNull();

    const first = await c
      .post(`/api/projects/${p.project.id}/jobs/${jobId}/retry`)
      .set('idempotency-key', 'btn-1')
      .send({});
    expect(first.status).toBe(202);
    const again = await c
      .post(`/api/projects/${p.project.id}/jobs/${jobId}/retry`)
      .set('idempotency-key', 'btn-1')
      .send({});
    expect([again.status, again.body.data.operation.id]).toEqual([200, first.body.data.operation.id]);

    const detail = await c.get(`/api/projects/${p.project.id}/jobs/${jobId}`);
    expect(detail.body.data).toMatchObject({
      status: 'RETRYING',
      payload: { data: { to: 'a@example.com' } },
      recoveries: [{ kind: 'RETRY', status: 'RUNNING', actor: `user:${p.owner.user.id}` }],
    });
    expect(detail.body.data.events.map((e: { type: string }) => e.type)).toContain('recovery.retry');
    const audit = await t.db.auditLog.findFirstOrThrow({ where: { action: 'job.retry' } });
    expect(audit.targetId).toBe(jobId);
  });

  it('manages retry policies with revisions and optimistic concurrency', async () => {
    const p = await projectWithKey(t);
    const base = `/api/projects/${p.project.id}/retry-policies`;
    const created = await p.owner.client.post(base).send({
      name: 'emails',
      queueName: 'emails',
      maxAttempts: 5,
      initialDelayMs: 1000,
      maxDelayMs: 60000,
    });
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({ backoff: 'EXPONENTIAL', jitter: 'EQUAL', version: 1 });
    const id = created.body.data.id as string;
    expect((await p.owner.client.patch(`${base}/${id}`).send({ maxAttempts: 6, expectedVersion: 1 })).status).toBe(200);
    const stale = await p.owner.client.patch(`${base}/${id}`).send({ maxAttempts: 7, expectedVersion: 1 });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'CONCURRENT_UPDATE']);
    const bad = await p.owner.client
      .post(base)
      .send({ name: 'x', maxAttempts: 2, initialDelayMs: 5000, maxDelayMs: 10 });
    expect(bad.body.error.details.fields).toHaveProperty('maxDelayMs');
    expect((await p.owner.client.get(`${base}/${id}/revisions`)).body.data).toHaveLength(2);
    expect((await p.owner.client.delete(`${base}/${id}`)).body.data).toEqual({ deleted: true });
  });

  it('starts a bulk retry and reports its progress', async () => {
    const p = await projectWithKey(t);
    await reportFailed(p, 'b-1');
    await reportFailed(p, 'b-2');
    const res = await p.owner.client
      .post(`/api/projects/${p.project.id}/bulk-operations`)
      .send({ kind: 'RETRY', filter: { status: ['DEAD_LETTER'] } });
    expect(res.status).toBe(202);
    expect(res.body.data).toMatchObject({ total: 2, status: 'PENDING', percent: 0 });
    const both = await p.owner.client
      .post(`/api/projects/${p.project.id}/bulk-operations`)
      .send({ kind: 'RETRY', jobIds: [], filter: {} });
    expect(both.status).toBe(400);
    const got = await p.owner.client.get(`/api/projects/${p.project.id}/bulk-operations/${res.body.data.id}`);
    expect(got.body.data.id).toBe(res.body.data.id);
  });

  it('pauses queues and shows their counts', async () => {
    const p = await projectWithKey(t);
    await reportFailed(p, 'q-1');
    const queues = (await p.owner.client.get(`/api/projects/${p.project.id}/queues`)).body.data;
    const emails = queues.find((q: { name: string }) => q.name === 'emails');
    expect(emails.counts).toEqual({ DEAD_LETTER: 1 });
    const paused = await p.owner.client
      .patch(`/api/projects/${p.project.id}/queues/${emails.id}`)
      .send({ paused: true, concurrency: 2 });
    expect(paused.body.data).toMatchObject({ paused: true, concurrency: 2 });
  });
});

describe('recovery settings', () => {
  it('switches to push mode with a public https webhook and refuses internal addresses', async () => {
    const p = await projectWithKey(t);
    const url = `/api/projects/${p.project.id}/recovery`;
    expect((await p.owner.client.get(url)).body.data).toMatchObject({
      mode: 'PULL',
      hasWebhookSecret: false,
      encryptionConfigured: false,
      agents: [],
    });
    for (const bad of [
      'http://example.com/hook',
      'https://localhost/hook',
      'https://169.254.169.254/x',
      'https://u:p@example.com',
    ]) {
      const res = await p.owner.client.patch(url).send({ mode: 'PUSH', webhookUrl: bad });
      expect(res.status, bad).toBe(400);
    }
    const ok = await p.owner.client
      .patch(url)
      .send({ mode: 'PUSH', webhookUrl: 'https://hooks.example.com/deadletter' });
    expect(ok.body.data).toMatchObject({ mode: 'PUSH', webhookUrl: 'https://hooks.example.com/deadletter' });
    // No APP_ENCRYPTION_KEY on this server: secrets cannot be stored safely.
    const secret = await p.owner.client.post(`${url}/webhook-secret`).send({});
    expect([secret.status, secret.body.error.code]).toEqual([503, 'ENCRYPTION_NOT_CONFIGURED']);
  });

  it('creates a webhook secret once and stores it only encrypted', async () => {
    const withKey = await createTestApp({ email: 'disabled', env: { APP_ENCRYPTION_KEY: ENC_KEY } });
    try {
      const p = await projectWithKey(withKey);
      const url = `/api/projects/${p.project.id}/recovery`;
      expect((await p.owner.client.get(url)).body.data.encryptionConfigured).toBe(true);
      const res = await p.owner.client.post(`${url}/webhook-secret`).send({});
      expect(res.status).toBe(201);
      expect(res.headers['cache-control']).toBe('no-store');
      const secret = res.body.data.secret as string;
      expect(secret).toMatch(/^whsec_[A-Za-z0-9_-]{43}$/);
      const row = await withKey.db.project.findUniqueOrThrow({ where: { id: p.project.id } });
      expect(row.webhookSecretEnc).not.toContain(secret);
      expect(decryptSecret(row.webhookSecretEnc!, Buffer.from(ENC_KEY, 'base64'), p.project.id)).toBe(secret);
      expect((await p.owner.client.get(url)).body.data.hasWebhookSecret).toBe(true);
    } finally {
      await withKey.close();
    }
  });
});

describe('public recovery API and agent protocol', () => {
  it('retries by external id (needs the recover permission) and serves the command to an agent', async () => {
    const p = await projectWithKey(t, ['jobs:write', 'jobs:read', 'recover']);
    await reportFailed(p, 'ext-1');
    const writer = await projectWithKey(t, ['jobs:write']);
    expect((await writer.api.post('/v1/jobs/ext-1/retry').send({})).status).toBe(403);

    const retry = await p.api.post('/v1/jobs/ext-1/retry').send({ idempotencyKey: 'r1' });
    expect(retry.status).toBe(202);
    expect(retry.body.data).toMatchObject({
      operation: { kind: 'RETRY', attemptNumber: 2 },
      job: { status: 'RETRYING' },
    });
    await runWorkerOnce();

    const poll = await p.api.get('/v1/commands?wait=0&agentId=agent-1');
    expect(poll.status).toBe(200);
    const [cmd] = poll.body.data;
    expect(cmd).toMatchObject({ attempt: 2, trigger: 'MANUAL_RETRY', job: { externalId: 'ext-1', name: 'send' } });
    expect((await p.owner.client.get(`/api/projects/${p.project.id}/recovery`)).body.data.agents).toEqual(['agent-1']);

    const renew = await p.api.post(`/v1/commands/${cmd.id}/ack?agentId=agent-1`).send({ status: 'running' });
    expect(renew.body.data.status).toBe('LEASED');
    const thief = await p.api.post(`/v1/commands/${cmd.id}/ack?agentId=agent-2`).send({ status: 'done' });
    expect([thief.status, thief.body.error.code]).toEqual([409, 'COMMAND_NOT_LEASED']);

    const ref = { id: 'ext-1', queue: 'emails', name: 'send' };
    await p.api.post('/v1/events/batch').send({
      events: [
        { id: `${cmd.eventIdPrefix}.started`, type: 'job.started', job: ref, attempt: 2 },
        { id: `${cmd.eventIdPrefix}.succeeded`, type: 'job.succeeded', job: ref, attempt: 2 },
      ],
    });
    expect((await p.api.post(`/v1/commands/${cmd.id}/ack?agentId=agent-1`).send({ status: 'done' })).status).toBe(200);
    expect((await p.api.get('/v1/jobs/ext-1')).body.data).toMatchObject({ status: 'COMPLETED', attemptCount: 2 });
  });

  it('long-polls until work arrives or the wait ends', async () => {
    const p = await projectWithKey(t);
    const started = Date.now();
    const res = await p.api.get('/v1/commands?wait=1');
    expect(res.body.data).toEqual([]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(900);
  });

  it('submits managed jobs, and cancels and replays by external id', async () => {
    const p = await projectWithKey(t, ['jobs:write', 'jobs:read', 'recover']);
    const sub = await p.api.post('/v1/jobs').send({ id: 'm-1', queue: 'reports', name: 'build', payload: { day: 1 } });
    expect(sub.status).toBe(202);
    expect(sub.body.data).toMatchObject({ created: true, job: { status: 'QUEUED' } });
    const cancel = await p.api.post('/v1/jobs/m-1/cancel').send({ reason: 'not needed' });
    expect(cancel.body.data.job.status).toBe('CANCELLED');
    const replay = await p.api.post('/v1/jobs/m-1/replay').set('idempotency-key', 'rp-1').send({});
    expect(replay.status).toBe(202);
    expect(replay.body.data.job.externalId).toMatch(/^m-1:replay:/);
    expect((await p.api.post('/v1/jobs/nope/retry').send({})).status).toBe(404);
  });
});
