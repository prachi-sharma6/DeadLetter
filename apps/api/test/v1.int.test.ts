import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { PLAN_LIMITS } from '@deadletter/shared';
import { v1Routes } from '../src/v1/routes';
import { V1_RULES } from '../src/v1/registry';
import { createTestApp, projectWithKey, signedUpUser, type TestApp } from './harness';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ email: 'disabled' });
});
afterAll(() => t.close());
beforeEach(() => t.reset());

let n = 0;
const job = (id = `job-${++n}`) => ({ id, queue: 'emails', name: 'send-welcome' });

describe('authentication', () => {
  it('requires an API key and says how to send one', async () => {
    const res = await request(t.app).get('/v1/project');
    expect(res.status).toBe(401);
    expect(res.headers['www-authenticate']).toBe('Bearer');
    expect(res.body.error).toMatchObject({ code: 'UNAUTHENTICATED', requestId: expect.any(String) });
    expect(res.body.error.message).toContain('Authorization: Bearer');
  });

  it('rejects malformed, unknown and revoked keys', async () => {
    const p = await projectWithKey(t);
    for (const bad of ['nope', `${p.key.slice(0, -2)}xx`, 'dl_live_000000000000_' + 'a'.repeat(43)]) {
      const res = await request(t.app).get('/v1/project').set('authorization', `Bearer ${bad}`);
      expect(res.status).toBe(401);
    }
    await p.owner.client.post(`/api/projects/${p.project.id}/api-keys/${p.keyId}/revoke`);
    const revoked = await p.api.get('/v1/project');
    expect(revoked.status).toBe(401);
    expect(revoked.body.error.message).toMatch(/revoked/);
  });

  it('accepts the X-API-Key header too', async () => {
    const p = await projectWithKey(t);
    expect((await request(t.app).get('/v1/project').set('x-api-key', p.key)).status).toBe(200);
  });

  it('never accepts a browser session cookie', async () => {
    const user = await signedUpUser(t);
    expect((await user.client.get('/v1/project')).status).toBe(401);
  });

  it('describes the key, its project and today’s usage', async () => {
    const p = await projectWithKey(t);
    await p.api.post('/v1/events').send({ type: 'job.enqueued', job: job() });
    const res = await p.api.get('/v1/project');
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      project: { id: p.project.id, name: 'Ingest project', slug: p.project.slug },
      key: { prefix: p.key.slice(0, 20), scopes: ['jobs:write', 'jobs:read'] },
      limits: {
        jobsPerDay: PLAN_LIMITS.FREE.jobsPerProjectPerDay,
        maxPayloadBytes: PLAN_LIMITS.FREE.maxPayloadBytes,
        jobsToday: 1,
      },
    });
  });
});

describe('permissions', () => {
  it('needs jobs:write to report and jobs:read to read', async () => {
    const reader = await projectWithKey(t, ['jobs:read']);
    const write = await reader.api.post('/v1/events').send({ type: 'job.enqueued', job: job() });
    expect(write.status).toBe(403);
    expect(write.body.error.message).toContain('"jobs:write"');

    const writer = await projectWithKey(t, ['jobs:write']);
    await writer.api.post('/v1/events').send({ type: 'job.enqueued', job: job('x') });
    expect((await writer.api.get('/v1/jobs/x')).status).toBe(403);
  });

  it('cannot read another project’s jobs', async () => {
    const a = await projectWithKey(t);
    const b = await projectWithKey(t);
    await a.api.post('/v1/events').send({ type: 'job.enqueued', job: job('secret-job') });
    expect((await a.api.get('/v1/jobs/secret-job')).status).toBe(200);
    expect((await b.api.get('/v1/jobs/secret-job')).body.error.code).toBe('NOT_FOUND');
  });
});

describe('POST /v1/events', () => {
  it('reports a job through its lifecycle without Origin or cookies (server-to-server)', async () => {
    const p = await projectWithKey(t);
    const ref = job('emails:1:1734254400000/a b');
    const steps = [
      { type: 'job.enqueued', job: ref, payload: { to: 'x@example.com', apiKey: 'k' } },
      { type: 'job.started', job: ref, attempt: 1 },
      { type: 'job.failed', job: ref, attempt: 1, willRetry: true, error: { type: 'TimeoutError', message: 't' } },
      { type: 'job.started', job: ref, attempt: 2 },
      { type: 'job.succeeded', job: ref, attempt: 2, durationMs: 9 },
    ];
    const statuses = [];
    for (const s of steps) {
      const res = await p.api.post('/v1/events').send(s);
      expect(res.status).toBe(200);
      statuses.push(res.body.data.jobStatus);
    }
    expect(statuses).toEqual(['QUEUED', 'PROCESSING', 'RETRYING', 'PROCESSING', 'COMPLETED']);

    const view = await p.api.get(`/v1/jobs/${encodeURIComponent(ref.id)}`);
    expect(view.status).toBe(200);
    expect(view.body.data).toMatchObject({
      externalId: ref.id,
      status: 'COMPLETED',
      attemptCount: 2,
      attempts: [
        { attempt: 1, status: 'FAILED', errorType: 'TimeoutError' },
        { attempt: 2, status: 'SUCCEEDED', durationMs: 9 },
      ],
    });
  });

  it('returns 400 with field details for an invalid event', async () => {
    const p = await projectWithKey(t);
    const res = await p.api.post('/v1/events').send({ type: 'job.started', job: { id: 'a', queue: '' }, attempt: 0 });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
    expect(Object.keys(res.body.error.details.fields)).toEqual(
      expect.arrayContaining(['job.queue', 'job.name', 'attempt']),
    );
  });

  it('maps rejections to HTTP statuses', async () => {
    const p = await projectWithKey(t);
    const big = await p.api
      .post('/v1/events')
      .send({ type: 'job.enqueued', job: job('big'), payload: 'x'.repeat(PLAN_LIMITS.FREE.maxPayloadBytes) });
    expect([big.status, big.body.error.code]).toEqual([413, 'PAYLOAD_TOO_LARGE']);

    await p.api.post('/v1/events').send({ type: 'job.enqueued', job: job('dup'), payload: 1 });
    const conflict = await p.api.post('/v1/events').send({ type: 'job.enqueued', job: job('dup'), payload: 2 });
    expect([conflict.status, conflict.body.error.code]).toEqual([409, 'JOB_ID_CONFLICT']);
  });

  it('answers a re-sent event id as a duplicate', async () => {
    const p = await projectWithKey(t);
    const e = { id: 'evt-1', type: 'job.enqueued', job: job() };
    expect((await p.api.post('/v1/events').send(e)).body.data.status).toBe('accepted');
    expect((await p.api.post('/v1/events').send(e)).body.data.status).toBe('duplicate');
  });
});

describe('POST /v1/events/batch', () => {
  it('reports each event separately', async () => {
    const p = await projectWithKey(t);
    const ref = job();
    const res = await p.api.post('/v1/events/batch').send({
      events: [
        { id: 'a', type: 'job.enqueued', job: ref },
        { id: 'b', type: 'job.started', job: ref, attempt: 'one' },
        { id: 'c', type: 'job.started', job: ref, attempt: 1 },
        { id: 'a', type: 'job.enqueued', job: ref },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ accepted: 2, duplicates: 1, rejected: 1 });
    expect(res.body.data.results.map((r: { id: string; status: string }) => [r.id, r.status])).toEqual([
      ['a', 'accepted'],
      ['b', 'rejected'],
      ['c', 'accepted'],
      ['a', 'duplicate'],
    ]);
  });

  it('rejects an empty or oversized batch as a whole', async () => {
    const p = await projectWithKey(t);
    expect((await p.api.post('/v1/events/batch').send({ events: [] })).status).toBe(400);
    const tooMany = Array.from({ length: 101 }, () => ({ type: 'job.enqueued', job: job() }));
    expect((await p.api.post('/v1/events/batch').send({ events: tooMany })).status).toBe(400);
    expect((await p.api.post('/v1/events/batch').send('nope')).status).toBe(400);
  });
});

describe('Idempotency-Key', () => {
  it('replays the stored response for a retried request', async () => {
    const p = await projectWithKey(t);
    const body = { events: [{ type: 'job.enqueued', job: job('idem') }] };
    const first = await p.api.post('/v1/events/batch').set('idempotency-key', 'batch-1').send(body);
    const again = await p.api.post('/v1/events/batch').set('idempotency-key', 'batch-1').send(body);
    expect(again.status).toBe(200);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body).toEqual(first.body);
    expect(await t.db.jobEvent.count()).toBe(1); // no event id, yet applied once

    const different = await p.api
      .post('/v1/events/batch')
      .set('idempotency-key', 'batch-1')
      .send({ events: [{ type: 'job.enqueued', job: job('other') }] });
    expect([different.status, different.body.error.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
  });

  it('does not store failed requests, so they can be retried', async () => {
    const p = await projectWithKey(t);
    const bad = await p.api.post('/v1/events').set('idempotency-key', 'k1').send({ type: 'job.started' });
    expect(bad.status).toBe(400);
    // The failed attempt released the key: a corrected request with the same key runs for real.
    const fixed = await p.api
      .post('/v1/events')
      .set('idempotency-key', 'k1')
      .send({ type: 'job.enqueued', job: job() });
    expect(fixed.status).toBe(200);
    expect(fixed.headers['idempotent-replayed']).toBeUndefined();
  });
});

describe('rate limits', () => {
  it('limits each key and reports Retry-After', async () => {
    const limited = await createTestApp({ email: 'disabled', rateLimits: 'on' });
    // Counters from earlier runs (e.g. sign-ups per IP) would otherwise make this test depend on history.
    const stale = await limited.redis.keys('dl:rl:*');
    if (stale.length) await limited.redis.del(...stale);
    try {
      const p = await projectWithKey(limited);
      const counter = `dl:rl:${V1_RULES.key.name}:${p.keyId}`;
      const ok = await request(limited.app).get('/v1/project').set('authorization', `Bearer ${p.key}`);
      expect(ok.headers['ratelimit-limit']).toBe(String(V1_RULES.key.limit));
      await limited.redis.set(counter, V1_RULES.key.limit, 'PX', 30_000); // as if the minute's budget were spent
      const res = await request(limited.app).get('/v1/project').set('authorization', `Bearer ${p.key}`);
      expect(res.status).toBe(429);
      expect(res.body.error.code).toBe('RATE_LIMITED');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
      expect(res.headers['ratelimit-remaining']).toBe('0');
      await limited.redis.del(counter);
    } finally {
      await limited.close();
    }
  });
});

describe('documentation', () => {
  it('serves an OpenAPI document that covers every /v1 route', async () => {
    const res = await request(t.app).get('/v1/openapi.json');
    expect(res.status).toBe(200);
    expect(res.body.openapi).toBe('3.0.3');
    const documented = Object.entries(res.body.paths as Record<string, Record<string, unknown>>).flatMap(
      ([path, ops]) => Object.keys(ops).map((m) => `${m} ${path}`),
    );
    expect(documented.sort()).toEqual(v1Routes.map((r) => `${r.method} ${r.path.replace(/:(\w+)/g, '{$1}')}`).sort());
    expect(res.body.components.schemas).toHaveProperty('EventInput');
    expect(res.body.paths['/events'].post.parameters[0].name).toBe('Idempotency-Key');
  });

  it('serves the interactive reference from our own origin', async () => {
    const page = await request(t.app).get('/docs/api');
    expect(page.status).toBe(200);
    expect(page.text).toContain('/docs/api/swagger-ui-bundle.js');
    expect((await request(t.app).get('/docs/api/swagger-ui-bundle.js')).status).toBe(200);
    expect((await request(t.app).get('/docs/api/init.js')).text).toContain('/v1/openapi.json');
  });

  it('answers unknown /v1 paths with the JSON error envelope', async () => {
    const p = await projectWithKey(t);
    const res = await p.api.get('/v1/nope');
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe('NOT_FOUND');
  });
});
