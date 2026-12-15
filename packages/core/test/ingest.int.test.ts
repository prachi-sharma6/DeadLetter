import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { PLAN_LIMITS } from '@deadletter/shared';
import { getJobByExternalId, ingestBatch, ingestEvent, utcDay, type IngestContext } from '../src';
import { createProject, resetDb, testDb } from './fixtures';

const db = testDb();
afterAll(() => db.$disconnect());

let ctx: IngestContext;
let n = 0;
const jobRef = (id = `job-${++n}`, queue = 'emails') => ({ id, queue, name: 'send-welcome' });

beforeEach(async () => {
  await resetDb(db);
  const { project } = await createProject(db);
  ctx = { projectId: project.id, plan: 'FREE', redactKeys: ['customerRef'], actor: 'apikey:dl_live_test' };
});

const jobRow = (externalId: string) =>
  db.job.findUniqueOrThrow({
    where: { projectId_externalId: { projectId: ctx.projectId, externalId } },
    include: { attempts: { orderBy: { attemptNumber: 'asc' } }, payload: true, events: { orderBy: { id: 'asc' } } },
  });

describe('reporting a job lifecycle', () => {
  it('records enqueue, a failed attempt that is retried, and the successful retry', async () => {
    const job = jobRef('order-1');
    const r = await ingestBatch(db, ctx, [
      {
        id: 'e1',
        type: 'job.enqueued',
        job: { ...job, maxAttempts: 3 },
        payload: { to: 'a@example.com', password: 'hunter2', customerRef: 'C-1' },
        metadata: { tenant: 'acme' },
      },
      { id: 'e2', type: 'job.started', job, attempt: 1, workerId: 'w1' },
      {
        id: 'e3',
        type: 'job.failed',
        job,
        attempt: 1,
        durationMs: 40,
        willRetry: true,
        error: {
          type: 'TimeoutError',
          message: 'SMTP timed out after 3000ms',
          stack: 'Error\n    at send (src/mail.ts:1:1)',
        },
      },
      { id: 'e4', type: 'job.started', job, attempt: 2 },
      { id: 'e5', type: 'job.succeeded', job, attempt: 2, durationMs: 12, result: { messageId: 'm-1' } },
    ]);
    expect(r).toMatchObject({ accepted: 5, duplicates: 0, rejected: 0 });
    expect(r.results.map((x) => x.jobStatus)).toEqual(['QUEUED', 'PROCESSING', 'RETRYING', 'PROCESSING', 'COMPLETED']);

    const row = await jobRow('order-1');
    expect(row).toMatchObject({
      status: 'COMPLETED',
      mode: 'REPORTED',
      attemptCount: 2,
      maxAttempts: 3,
      lastDurationMs: 12,
      metadata: { tenant: 'acme' },
      lastErrorType: 'TimeoutError',
    });
    expect(row.finishedAt).not.toBeNull();
    expect(row.waitMs).toBeGreaterThanOrEqual(0);
    expect(row.attempts.map((a) => [a.attemptNumber, a.status, a.trigger])).toEqual([
      [1, 'FAILED', 'INITIAL'],
      [2, 'SUCCEEDED', 'AUTO_RETRY'],
    ]);
    expect(row.attempts[0]).toMatchObject({ workerId: 'w1', durationMs: 40, errorType: 'TimeoutError' });
    // Payload stored redacted: default keys and the project's own redact keys.
    expect(row.payload?.data).toEqual({ to: 'a@example.com', password: '[REDACTED]', customerRef: '[REDACTED]' });
    expect(row.payload?.result).toEqual({ messageId: 'm-1' });
    expect(row.events.map((e) => [e.type, e.clientEventId, e.actor])).toEqual([
      ['job.enqueued', 'e1', 'apikey:dl_live_test'],
      ['job.started', 'e2', 'apikey:dl_live_test'],
      ['job.failed', 'e3', 'apikey:dl_live_test'],
      ['job.started', 'e4', 'apikey:dl_live_test'],
      ['job.succeeded', 'e5', 'apikey:dl_live_test'],
    ]);
    expect(row.events[2]!.message).toBe('Attempt 1 failed: TimeoutError: SMTP timed out after 3000ms');

    const group = await db.errorGroup.findFirstOrThrow({ where: { projectId: ctx.projectId } });
    expect(group).toMatchObject({ occurrences: 1, errorType: 'TimeoutError', queueName: 'emails' });
    expect(row.attempts[0]!.errorGroupId).toBe(group.id);
    expect(await db.queue.count({ where: { projectId: ctx.projectId, name: 'emails' } })).toBe(1);
  });

  it('ends in DEAD_LETTER when the runtime gives up and FAILED for permanent errors', async () => {
    const a = jobRef();
    const b = jobRef();
    await ingestBatch(db, ctx, [
      { type: 'job.failed', job: a, attempt: 3, error: { type: 'Error', message: 'boom' } },
      { type: 'job.failed', job: b, attempt: 1, retryable: false, error: { type: 'ValidationError', message: 'bad' } },
    ]);
    expect((await jobRow(a.id)).status).toBe('DEAD_LETTER');
    expect((await jobRow(b.id)).status).toBe('FAILED');
  });

  it('marks attempts that never reported a result as abandoned when a newer attempt starts', async () => {
    const job = jobRef();
    await ingestBatch(db, ctx, [
      { type: 'job.started', job, attempt: 1 },
      { type: 'job.started', job, attempt: 2 },
    ]);
    const row = await jobRow(job.id);
    expect(row.attempts.map((a) => a.status)).toEqual(['ABANDONED', 'RUNNING']);
    expect(row).toMatchObject({ status: 'PROCESSING', attemptCount: 2 });
  });

  it('cancels a job and keeps late events from reopening it', async () => {
    const job = jobRef();
    const r = await ingestBatch(db, ctx, [
      { type: 'job.started', job, attempt: 1 },
      { type: 'job.cancelled', job, reason: 'user deleted account' },
      { type: 'job.succeeded', job, attempt: 1 },
      { type: 'job.started', job, attempt: 2 },
    ]);
    expect(r.results.map((x) => [x.status, x.jobStatus, x.note])).toEqual([
      ['accepted', 'PROCESSING', undefined],
      ['accepted', 'CANCELLED', undefined],
      ['accepted', 'CANCELLED', 'Job is already CANCELLED'],
      ['accepted', 'CANCELLED', 'Job is already CANCELLED'],
    ]);
    const row = await jobRow(job.id);
    // The attempt that was running when the job was cancelled still gets its result.
    expect(row.attempts.map((a) => a.status)).toEqual(['SUCCEEDED']);
    expect(row.events[1]!.message).toBe('Cancelled: user deleted account');
  });

  it('adds log lines to the timeline without changing the job', async () => {
    const job = jobRef();
    await ingestEvent(db, ctx, { type: 'job.enqueued', job });
    const r = await ingestEvent(db, ctx, {
      type: 'job.log',
      job,
      level: 'warn',
      message: 'retrying SMTP with fallback host',
      data: { host: 'smtp2', token: 'abc' },
    });
    expect(r).toMatchObject({ status: 'accepted', jobStatus: 'QUEUED' });
    const event = (await jobRow(job.id)).events[1]!;
    expect(event).toMatchObject({ type: 'job.log', message: 'retrying SMTP with fallback host' });
    expect(event.data).toEqual({ level: 'warn', data: { host: 'smtp2', token: '[REDACTED]' } });
  });
});

describe('late, repeated and out-of-order events', () => {
  it('accepts a result before the job was ever registered, then attaches the payload', async () => {
    const job = jobRef();
    await ingestEvent(db, ctx, { type: 'job.succeeded', job, attempt: 1, durationMs: 5 });
    const late = await ingestBatch(db, ctx, [
      { type: 'job.started', job, attempt: 1 },
      { type: 'job.enqueued', job, payload: { a: 1 } },
    ]);
    expect(late.results.map((x) => x.note)).toEqual([
      'Attempt 1 already finished (SUCCEEDED)',
      undefined, // the payload was attached
    ]);
    const row = await jobRow(job.id);
    expect(row).toMatchObject({ status: 'COMPLETED', attemptCount: 1 });
    expect(row.payload?.data).toEqual({ a: 1 });
    expect(row.attempts).toHaveLength(1);
  });

  it('answers a re-sent event as a duplicate and changes nothing', async () => {
    const job = jobRef();
    const event = { id: 'evt-1', type: 'job.started', job, attempt: 1 };
    expect(await ingestEvent(db, ctx, event)).toMatchObject({ status: 'accepted', jobStatus: 'PROCESSING' });
    expect(await ingestEvent(db, ctx, event)).toMatchObject({
      status: 'duplicate',
      id: 'evt-1',
      jobStatus: 'PROCESSING',
    });
    expect((await jobRow(job.id)).events).toHaveLength(1);
  });

  it('applies concurrent copies of the same event exactly once', async () => {
    const job = jobRef();
    const event = { id: 'evt-race', type: 'job.enqueued', job, payload: { x: 1 } };
    const results = await Promise.all(Array.from({ length: 10 }, () => ingestEvent(db, ctx, event)));
    expect(results.filter((r) => r.status === 'accepted')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'duplicate')).toHaveLength(9);
    expect((await jobRow(job.id)).events).toHaveLength(1);
  });

  it('creates one job and consumes one unit of quota when its first events race', async () => {
    const job = jobRef();
    const results = await Promise.all([
      ingestEvent(db, ctx, { type: 'job.enqueued', job }),
      ingestEvent(db, ctx, { type: 'job.started', job, attempt: 1 }),
      ingestEvent(db, ctx, { type: 'job.log', job, message: 'hello' }),
      ingestEvent(db, ctx, { type: 'job.succeeded', job, attempt: 1 }),
    ]);
    expect(results.every((r) => r.status === 'accepted')).toBe(true);
    expect(await db.job.count({ where: { projectId: ctx.projectId } })).toBe(1);
    expect((await db.usageCounter.findFirstOrThrow({ where: { projectId: ctx.projectId } })).jobsCreated).toBe(1);
    expect((await jobRow(job.id)).status).toBe('COMPLETED');
  });
});

describe('rejections', () => {
  it('rejects invalid events individually without affecting the rest of the batch', async () => {
    const r = await ingestBatch(db, ctx, [
      { id: 'bad', type: 'job.started', job: jobRef(), attempt: 0 },
      { type: 'job.nope', job: jobRef() },
      { type: 'job.enqueued', job: jobRef() },
    ]);
    expect(r).toMatchObject({ accepted: 1, rejected: 2 });
    expect(r.results[0]).toMatchObject({ id: 'bad', status: 'rejected', error: { code: 'VALIDATION_ERROR' } });
    expect(r.results[0]!.error!.message).toMatch(/^attempt:/);
    expect(r.results[1]!.error!.code).toBe('VALIDATION_ERROR');
  });

  it('rejects payloads over the plan limit before creating anything', async () => {
    const job = jobRef();
    const big = 'x'.repeat(PLAN_LIMITS.FREE.maxPayloadBytes);
    const r = await ingestEvent(db, ctx, { type: 'job.enqueued', job, payload: { big } });
    expect(r).toMatchObject({ status: 'rejected', error: { code: 'PAYLOAD_TOO_LARGE' } });
    expect(await db.job.count()).toBe(0);
    expect(await db.usageCounter.count()).toBe(0);
  });

  it('rejects timestamps from the future', async () => {
    const r = await ingestEvent(db, ctx, {
      type: 'job.enqueued',
      job: jobRef(),
      timestamp: new Date(Date.now() + 10 * 60_000).toISOString(),
    });
    expect(r.error?.code).toBe('INVALID_TIMESTAMP');
  });

  it('uses the client timestamp for history', async () => {
    const at = '2026-12-01T10:00:00.000Z';
    const job = jobRef();
    await ingestEvent(db, ctx, { type: 'job.enqueued', job, timestamp: at });
    const row = await jobRow(job.id);
    expect(row.createdAt.toISOString()).toBe(at);
    expect(row.events[0]!.createdAt.toISOString()).toBe(at);
  });

  it('detects an external id reused for a different payload', async () => {
    const job = jobRef();
    await ingestEvent(db, ctx, { type: 'job.enqueued', job, payload: { a: 1 } });
    expect(await ingestEvent(db, ctx, { type: 'job.enqueued', job, payload: { a: 1 } })).toMatchObject({
      status: 'accepted',
      note: 'Job was already registered',
    });
    expect(await ingestEvent(db, ctx, { type: 'job.enqueued', job, payload: { a: 2 } })).toMatchObject({
      status: 'rejected',
      error: { code: 'JOB_ID_CONFLICT' },
    });
  });

  it('enforces the daily job quota for new jobs only', async () => {
    const existing = jobRef();
    await ingestEvent(db, ctx, { type: 'job.enqueued', job: existing });
    await db.usageCounter.update({
      where: { projectId_day: { projectId: ctx.projectId, day: new Date(utcDay(new Date())) } },
      data: { jobsCreated: PLAN_LIMITS.FREE.jobsPerProjectPerDay },
    });
    const r = await ingestBatch(db, ctx, [
      { type: 'job.enqueued', job: jobRef() },
      { type: 'job.started', job: existing, attempt: 1 },
    ]);
    expect(r.results[0]).toMatchObject({ status: 'rejected', error: { code: 'QUOTA_EXCEEDED' } });
    expect(r.results[1]).toMatchObject({ status: 'accepted', jobStatus: 'PROCESSING' });
    expect(await db.job.count()).toBe(1);
  });

  it('limits how many queues ingestion may create', async () => {
    const limit = PLAN_LIMITS.FREE.queuesPerProject;
    await db.queue.createMany({
      data: Array.from({ length: limit - 1 }, (_, i) => ({ projectId: ctx.projectId, name: `q${i}` })),
    }); // plus "default" from the fixture = limit
    const r = await ingestEvent(db, ctx, { type: 'job.enqueued', job: jobRef('x', 'one-too-many') });
    expect(r).toMatchObject({ status: 'rejected', error: { code: 'QUOTA_EXCEEDED' } });
    expect(await ingestEvent(db, ctx, { type: 'job.enqueued', job: jobRef('y', 'q1') })).toMatchObject({
      status: 'accepted',
    });
  });

  it('redacts credentials in error messages and stacks', async () => {
    const job = jobRef();
    await ingestEvent(db, ctx, {
      type: 'job.failed',
      job,
      attempt: 1,
      error: {
        type: 'AuthError',
        message: 'header Bearer abcdefghijklmnop rejected for dl_live_0123456789ab_secretsecretsecret',
        stack: 'AuthError: Bearer abcdefghijklmnop\n    at x (a.ts:1:1)',
      },
    });
    const a = (await jobRow(job.id)).attempts[0]!;
    expect(a.errorMessage).toBe('header Bearer [REDACTED] rejected for [REDACTED]');
    expect(a.stack).not.toContain('abcdefghijklmnop');
  });
});

describe('getJobByExternalId', () => {
  it('returns the job with its attempts and hides other projects', async () => {
    const job = jobRef();
    await ingestBatch(db, ctx, [
      { type: 'job.started', job, attempt: 1 },
      { type: 'job.failed', job, attempt: 1, willRetry: true, error: { type: 'E', message: 'm' } },
    ]);
    const view = await getJobByExternalId(db, ctx.projectId, job.id);
    expect(view).toMatchObject({
      externalId: job.id,
      queue: 'emails',
      status: 'RETRYING',
      lastError: { type: 'E', message: 'm' },
      attempts: [{ attempt: 1, status: 'FAILED', errorType: 'E' }],
    });
    const other = await createProject(db);
    await expect(getJobByExternalId(db, other.project.id, job.id)).rejects.toThrow('Job not found');
  });
});
