import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import fc from 'fast-check';
import request from 'supertest';
import { JOB_STATUSES } from '@deadletter/shared';
import { createTestApp, projectWithKey, type TestApp } from './harness';

/**
 * Property-based fuzzing of the public ingestion API: thousands of generated events, valid, subtly wrong and plain
 * garbage, in random order and with duplicates. Properties:
 *   - the API never answers 5xx and always uses the documented response shapes;
 *   - re-sending events with ids changes nothing (idempotency);
 *   - the stored data stays consistent: valid statuses, no negative counters, and every job counted exactly once
 *     in the analytics rollups.
 * Failures print the smallest failing input (fast-check shrinking). Set FUZZ_RUNS to run longer.
 */
let t: TestApp;
let p: Awaited<ReturnType<typeof projectWithKey>>;
beforeAll(async () => {
  t = await createTestApp({ email: 'disabled' });
  await t.reset();
  p = await projectWithKey(t);
});
afterAll(() => t.close());

const RUNS = Number(process.env.FUZZ_RUNS ?? 60);
const DAY = 86_400_000;

const nasty = fc.constantFrom('', ' ', '\u0000', 'é', '😀', '<script>', "'; DROP TABLE", '../../etc', 'a'.repeat(300));
const text = fc.oneof(fc.string({ maxLength: 40 }), nasty);
const jobRef = (prefix: string) =>
  fc.record(
    {
      id: fc.constantFrom('a', 'b', 'c', 'd').map((s) => `${prefix}-${s}`),
      queue: fc.constantFrom('emails', 'reports', ' padded ', 'ünïcode'),
      name: fc.constantFrom('send', 'build', 'x'),
      type: fc.constantFrom('send', 'build'),
      maxAttempts: fc.integer({ min: 1, max: 5 }),
    },
    { requiredKeys: ['id', 'queue', 'name'] },
  );
const timestamp = fc
  .integer({ min: -2 * DAY, max: 60_000 })
  .map((offset) => new Date(Date.now() + offset).toISOString());
const attempt = fc.integer({ min: 1, max: 5 });

const validEvent = (prefix: string) =>
  fc.oneof(
    fc.record({ type: fc.constant('job.enqueued'), job: jobRef(prefix), timestamp, payload: fc.jsonValue() }),
    fc.record({ type: fc.constant('job.started'), job: jobRef(prefix), timestamp, attempt }),
    fc.record({
      type: fc.constant('job.succeeded'),
      job: jobRef(prefix),
      timestamp,
      attempt,
      durationMs: fc.integer({ min: 0, max: 600_000 }),
      result: fc.jsonValue(),
    }),
    fc.record({
      type: fc.constant('job.failed'),
      job: jobRef(prefix),
      timestamp,
      attempt,
      durationMs: fc.integer({ min: 0, max: 600_000 }),
      error: fc.record({ type: fc.constantFrom('Timeout', 'TypeError'), message: text, stack: fc.option(text) }),
      willRetry: fc.boolean(),
      retryable: fc.boolean(),
    }),
    fc.record({ type: fc.constant('job.cancelled'), job: jobRef(prefix), timestamp, reason: text }),
    fc.record({
      type: fc.constant('job.log'),
      job: jobRef(prefix),
      timestamp,
      level: fc.constantFrom('info', 'warn'),
      message: text,
    }),
  );

/** A valid event with one field replaced by anything (wrong type, missing, huge, nested, null…). */
const mutatedEvent = (prefix: string) =>
  fc
    .tuple(
      validEvent(prefix),
      fc.constantFrom('type', 'job', 'timestamp', 'attempt', 'error', 'id', 'durationMs', 'payload'),
      fc.anything({ maxDepth: 3 }),
    )
    .map(([e, k, v]) => ({ ...e, [k]: v }));

const withId = <T extends object>(arb: fc.Arbitrary<T>) =>
  fc.tuple(arb, fc.uuid()).map(([e, id]) => ({ ...e, id: `ev-${id}` }));

function expectWellFormed(res: request.Response) {
  expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBeLessThan(500);
  if (res.status >= 400) {
    expect(res.body.error).toMatchObject({ code: expect.any(String), message: expect.any(String) });
    expect(res.body.error.requestId).toEqual(expect.any(String));
  }
}

let runId = 0;
describe('ingestion API under fuzzing', () => {
  it('never fails with a server error on generated batches (valid, mutated and duplicated events)', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer().chain((seed) =>
          fc.array(fc.oneof(validEvent(`f${seed}`), mutatedEvent(`f${seed}`), withId(validEvent(`f${seed}`))), {
            minLength: 1,
            maxLength: 25,
          }),
        ),
        async (events) => {
          const res = await p.api.post('/v1/events/batch').send({ events: [...events, ...events.slice(0, 3)] });
          expectWellFormed(res);
          if (res.status === 200) {
            const d = res.body.data;
            expect(d.accepted + d.duplicates + d.rejected).toBe(events.length + Math.min(3, events.length));
          }
        },
      ),
      { numRuns: RUNS },
    );
  });

  it('never fails with a server error on arbitrary JSON or broken bodies', async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.jsonValue(), fc.anything({ maxDepth: 2 })), async (body) => {
        // Serialize ourselves: the HTTP client refuses to send bare numbers or booleans as a body.
        const json = JSON.stringify(body) ?? 'null';
        const send = (path: string, raw: string) => p.api.post(path).set('content-type', 'application/json').send(raw);
        expectWellFormed(await send('/v1/events', json));
        expectWellFormed(await send('/v1/events/batch', `{"events":${json}}`));
      }),
      { numRuns: RUNS },
    );
    await fc.assert(
      fc.asyncProperty(fc.string({ maxLength: 200 }), async (raw) => {
        const res = await p.api.post('/v1/events').set('content-type', 'application/json').send(raw);
        expectWellFormed(res);
      }),
      { numRuns: RUNS },
    );
  });

  it('is idempotent: sending the same identified events again changes nothing', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(withId(validEvent(`i${++runId}`)), { minLength: 1, maxLength: 20 }), async (events) => {
        const prefix = events[0]!.job.id.split('-')[0]!;
        const snapshot = () =>
          t.db.job.findMany({
            where: { projectId: p.project.id, externalId: { startsWith: `${prefix}-` } },
            select: { externalId: true, status: true, attemptCount: true, version: true, errorGroupId: true },
            orderBy: { externalId: 'asc' },
          });
        const first = await p.api.post('/v1/events/batch').send({ events });
        expectWellFormed(first);
        const before = await snapshot();
        const again = await p.api.post('/v1/events/batch').send({ events: [...events].reverse() });
        expect(again.status).toBe(200);
        expect(again.body.data.accepted).toBe(0);
        expect(await snapshot()).toEqual(before);
      }),
      { numRuns: Math.ceil(RUNS / 2) },
    );
  });

  it('leaves consistent data behind', async () => {
    const jobs = await t.db.job.findMany({ where: { projectId: p.project.id } });
    expect(jobs.length).toBeGreaterThan(10);
    for (const j of jobs) {
      expect(JOB_STATUSES).toContain(j.status);
      expect(j.attemptCount).toBeGreaterThanOrEqual(0);
      expect(j.version).toBeGreaterThanOrEqual(0);
    }
    // Every job appears exactly once in each rollup tier's "created" counter, however its events arrived.
    for (const table of ['jobStatsMinute', 'jobStatsHour'] as const) {
      const sum = await (t.db[table] as typeof t.db.jobStatsMinute).aggregate({
        where: { projectId: p.project.id },
        _sum: { created: true },
      });
      expect(sum._sum.created, table).toBe(jobs.length);
    }
    // No attempt numbers below 1, and none recorded twice for a job (unique index, but check the data too).
    const attempts = await t.db.jobAttempt.findMany({ where: { job: { projectId: p.project.id } } });
    expect(attempts.every((a) => a.attemptNumber >= 1)).toBe(true);
    expect(new Set(attempts.map((a) => `${a.jobId}:${a.attemptNumber}`)).size).toBe(attempts.length);
  });
});

describe('edge cases the fuzzer found or suggested', () => {
  it('accepts NUL characters in any string or key, storing them without it (PostgreSQL cannot store NUL)', async () => {
    const res = await p.api.post('/v1/events/batch').send({
      events: [
        {
          type: 'job.enqueued',
          job: { id: 'nul\u0000job', queue: 'emails', name: 'send' },
          payload: { 'k\u0000': 'v\u0000' },
        },
        { type: 'job.log', job: { id: 'nul\u0000job', queue: 'emails', name: 'send' }, message: 'a\u0000b' },
        {
          type: 'job.failed',
          job: { id: 'nul\u0000job', queue: 'emails', name: 'send' },
          attempt: 1,
          error: { type: 'E\u0000rr', message: 'bad\u0000byte' },
        },
      ],
    });
    expect(res.status).toBe(200);
    expect(res.body.data.accepted).toBe(3);
    const job = await t.db.job.findFirstOrThrow({ where: { projectId: p.project.id, externalId: 'nuljob' } });
    expect([job.lastErrorType, job.lastErrorMessage]).toEqual(['Err', 'badbyte']);
    const payload = await t.db.jobPayload.findUniqueOrThrow({ where: { jobId: job.id } });
    expect(JSON.stringify(payload)).not.toContain('\\u0000');
  });

  it('answers NUL in query strings and path ids with a client error, not a server error', async () => {
    const nul = await p.api.get('/v1/jobs/a%00b');
    expect(nul.status).toBe(400);
    expectWellFormed(nul);
    expectWellFormed(await p.owner.client.get(`/api/projects/${p.project.id}/jobs?q=%00`));
    expectWellFormed(await p.owner.client.get(`/api/projects/${p.project.id}/jobs?queue=x%00y&type=%00`));
  });

  it('rejects absurdly deep JSON without crashing', async () => {
    const deep = '['.repeat(50_000) + ']'.repeat(50_000);
    const res = await p.api
      .post('/v1/events')
      .set('content-type', 'application/json')
      .send(`{"type":"job.enqueued","job":{"id":"deep","queue":"q","name":"n"},"payload":${deep}}`);
    expectWellFormed(res);
    expect((await request(t.app).get('/api/health/live')).status).toBe(200); // still serving
  });
});
