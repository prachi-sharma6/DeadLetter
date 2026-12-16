import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '@deadletter/db';
import {
  ALERT_TOPIC,
  DisabledMailer,
  MemoryMailer,
  analyticsCsv,
  createBulkOperation,
  encryptSecret,
  errorGroupTrend,
  evaluatePeriodicAlerts,
  fireAlert,
  ingestBatch,
  ingestEvent,
  listErrorGroups,
  onJobFailed,
  onRecoveryComplete,
  projectAnalytics,
  runBulkChunk,
  type AlertDeps,
  type IngestContext,
  type RecoveryScope,
} from '../src';
import { KEY, actor, engineProject, failedJob, webhookServer } from './engine-fixtures';
import { resetDb, testDb } from './fixtures';

const db = testDb();
afterAll(() => db.$disconnect());

let ctx: IngestContext;
let project: Project;
let scope: RecoveryScope;
let mailer: MemoryMailer;
const deps = (over: Partial<AlertDeps> = {}): AlertDeps => ({
  db,
  mailer,
  encryptionKey: KEY,
  appOrigin: 'https://dl.example',
  allowPrivateNetworks: true,
  ...over,
});

beforeEach(async () => {
  await resetDb(db);
  ({ ctx, project, scope } = await engineProject(db));
  mailer = new MemoryMailer();
});

const job = (id: string, queue = 'emails') => ({ id, queue, name: 'send' });

describe('analytics rollups', () => {
  it('count each job and attempt exactly once, in the minute it happened', async () => {
    const minute = Math.floor((Date.now() - 3_600_000) / 60_000) * 60_000; // an hour ago (future times are rejected)
    const at = new Date(minute + 30_000).toISOString();
    const events = [
      { id: 'a1', type: 'job.enqueued', job: job('a'), timestamp: at },
      {
        id: 'a2',
        type: 'job.failed',
        job: job('a'),
        attempt: 1,
        willRetry: true,
        durationMs: 100,
        error: { type: 'E', message: 'x' },
        timestamp: at,
      },
      { id: 'a3', type: 'job.succeeded', job: job('a'), attempt: 2, durationMs: 300, timestamp: at },
      {
        id: 'b1',
        type: 'job.failed',
        job: job('b'),
        attempt: 1,
        durationMs: 50,
        error: { type: 'E', message: 'x' },
        timestamp: at,
      },
    ];
    await ingestBatch(db, ctx, events);
    await ingestBatch(db, ctx, events); // re-sent: duplicates must not count again
    await ingestEvent(db, ctx, { type: 'job.started', job: job('a'), attempt: 1, timestamp: at }); // late: no effect
    const rows = await db.jobStatsMinute.findMany({ where: { projectId: project.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      bucket: new Date(minute),
      queueName: 'emails',
      jobType: 'send',
      created: 2,
      succeeded: 1,
      failed: 2,
      retried: 1,
      deadLettered: 1,
      durationCount: 3,
    });
    expect(Number(rows[0]!.durationMsSum)).toBe(450);
    const hours = await db.jobStatsHour.findMany({ where: { projectId: project.id } });
    expect(hours).toHaveLength(1);
    expect(hours[0]).toMatchObject({
      bucket: new Date(Math.floor(minute / 3_600_000) * 3_600_000),
      created: 2,
      failed: 2,
    });
  });

  it('serve a gap-free series with documented rates, breakdowns and a safe CSV', async () => {
    const now = new Date();
    await ingestBatch(db, ctx, [
      { type: 'job.succeeded', job: job('ok-1'), attempt: 1, durationMs: 10 },
      { type: 'job.succeeded', job: job('ok-2', 'reports'), attempt: 1, durationMs: 30 },
      { type: 'job.succeeded', job: job('ok-3'), attempt: 1, durationMs: 20 },
      { type: 'job.failed', job: job('bad'), attempt: 1, error: { type: 'E', message: '=HYPERLINK("x")' } },
    ]);
    const a = await projectAnalytics(db, project.id, { range: '1h', now });
    expect(a.series).toHaveLength(60);
    expect(a.totals).toMatchObject({ created: 4, succeeded: 3, finalFailures: 1, successRate: 75, avgDurationMs: 20 });
    expect(a.byQueue.map((q) => q.name)).toEqual(['emails', 'reports']);
    const filtered = await projectAnalytics(db, project.id, { range: '24h', queue: 'reports', now });
    expect(filtered.series).toHaveLength(96);
    expect(filtered.totals).toMatchObject({ created: 1, succeeded: 1, successRate: 100 });
    const week = await projectAnalytics(db, project.id, { range: '7d', now }); // read from the hourly tier
    expect(week.series).toHaveLength(168);
    expect(week.totals).toEqual(a.totals);
    expect(week.byQueue).toEqual(a.byQueue);
    const csv = analyticsCsv(a);
    expect(csv.split('\n')[0]).toBe(
      'bucket,created,succeeded,failedAttempts,retried,finalFailures,successRate,retryRate,avgDurationMs',
    );
    expect(csv.split('\n')).toHaveLength(62); // header + 60 buckets + final newline
  });
});

describe('error trends', () => {
  it('count failures per bucket and mark new and rising groups', async () => {
    for (let i = 0; i < 4; i++) {
      await ingestEvent(db, ctx, {
        type: 'job.failed',
        job: job(`t${i}`),
        attempt: 1,
        error: { type: 'Timeout', message: 'slow' },
      });
    }
    const page = await listErrorGroups(db, project.id, { limit: 10 });
    expect(page.items[0]).toMatchObject({ errorType: 'Timeout', last24h: 4, prev24h: 0, isNew: true, rising: true });
    const trend = await errorGroupTrend(db, project.id, page.items[0]!.id, '1h');
    expect(trend.points).toHaveLength(60);
    expect(trend.points.reduce((s, p) => s + p.count, 0)).toBe(4);
    const other = await engineProject(db);
    await expect(errorGroupTrend(db, other.project.id, page.items[0]!.id, '1h')).rejects.toThrow(
      'Error group not found',
    );
  });
});

async function rule(data: Partial<Parameters<typeof db.alertRule.create>[0]['data']> & { type: string }) {
  return db.alertRule.create({
    data: {
      projectId: project.id,
      name: data.type,
      threshold: 1,
      windowMinutes: 15,
      cooldownMinutes: 30,
      channels: ['IN_APP'],
      ...data,
    } as Parameters<typeof db.alertRule.create>[0]['data'],
  });
}

describe('alerts on failed jobs', () => {
  it('ingestion queues an alert check when a job ends in failure', async () => {
    await failedJob(db, ctx);
    const msg = await db.outboxMessage.findFirstOrThrow({ where: { topic: ALERT_TOPIC } });
    expect(msg.payload).toMatchObject({ kind: 'job.failed', status: 'DEAD_LETTER' });
  });

  it('fires once into the in-app inbox, respecting cooldown and de-duplication', async () => {
    await rule({ type: 'CRITICAL_FAILURE', severity: 'CRITICAL' });
    const a = await failedJob(db, ctx);
    const b = await failedJob(db, ctx);
    const results = await Promise.all([
      onJobFailed(deps(), { projectId: project.id, jobId: a.id, status: 'DEAD_LETTER' }),
      onJobFailed(deps(), { projectId: project.id, jobId: a.id, status: 'DEAD_LETTER' }),
    ]);
    expect(results.sort()).toEqual([0, 1]); // concurrent evaluation fires once
    expect(await onJobFailed(deps(), { projectId: project.id, jobId: b.id, status: 'DEAD_LETTER' })).toBe(0); // cooldown
    const notes = await db.notification.findMany();
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ severity: 'CRITICAL', link: `/o/${scope.org.id}/p/${project.id}/jobs/${a.id}` });
    expect(notes[0]!.title).toBe('send-welcome ran out of retries');
    expect(await db.alertDelivery.findMany({ select: { channel: true, status: true } })).toEqual([
      { channel: 'IN_APP', status: 'SENT' },
    ]);
  });

  it('only matches its queue and type, and RETRY_EXHAUSTION ignores permanent failures', async () => {
    await rule({ type: 'CRITICAL_FAILURE', queueName: 'other-queue' });
    await rule({ type: 'RETRY_EXHAUSTION' });
    const j = await failedJob(db, ctx);
    expect(await onJobFailed(deps(), { projectId: project.id, jobId: j.id, status: 'FAILED' })).toBe(0);
  });

  it('emails the org admins (or the rule recipients), and reports email as not configured when it is', async () => {
    const r = await rule({ type: 'CRITICAL_FAILURE', channels: ['EMAIL'], cooldownMinutes: 0 });
    const admin = await db.user.create({ data: { email: 'owner@example.test', name: 'Owner', passwordHash: 'x' } });
    await db.membership.create({ data: { orgId: scope.org.id, userId: admin.id, role: 'OWNER' } });
    const j = await failedJob(db, ctx);
    await onJobFailed(deps(), { projectId: project.id, jobId: j.id, status: 'DEAD_LETTER' });
    expect(mailer.sent.map((m) => m.to)).toEqual(['owner@example.test']);
    expect(mailer.sent[0]!.subject).toBe('[DeadLetter] send-welcome ran out of retries');
    expect(mailer.sent[0]!.text).toContain(`https://dl.example/o/${scope.org.id}/p/${project.id}/jobs/${j.id}`);

    await db.alertRule.update({ where: { id: r.id }, data: { recipients: ['oncall@example.test'] } });
    const k = await failedJob(db, ctx);
    await onJobFailed(deps({ mailer: new DisabledMailer() }), {
      projectId: project.id,
      jobId: k.id,
      status: 'DEAD_LETTER',
    });
    expect(await db.alertDelivery.findFirstOrThrow({ where: { dedupeKey: `job:${k.id}:DEAD_LETTER` } })).toMatchObject({
      status: 'NOT_CONFIGURED',
    });
  });

  it('posts to Slack through the encrypted webhook URL', async () => {
    const hook = await webhookServer(() => ({ status: 200, body: 'ok' }));
    try {
      await db.project.update({
        where: { id: project.id },
        data: { slackWebhookEnc: encryptSecret(hook.url, KEY, `slack:${project.id}`) },
      });
      await rule({ type: 'CRITICAL_FAILURE', channels: ['SLACK', 'IN_APP'] });
      const j = await failedJob(db, ctx);
      await onJobFailed(deps(), { projectId: project.id, jobId: j.id, status: 'DEAD_LETTER' });
      expect(JSON.parse(hook.deliveries[0]!.body)).toMatchObject({
        text: expect.stringContaining('*send-welcome ran out of retries*'),
      });
      expect(
        (await db.alertDelivery.findMany({ orderBy: { channel: 'asc' } })).map((d) => [d.channel, d.status]),
      ).toEqual([
        ['IN_APP', 'SENT'],
        ['SLACK', 'SENT'],
      ]);
    } finally {
      await hook.close();
    }
  });

  it('a test alert ignores the cooldown and leaves it untouched', async () => {
    const r = await rule({ type: 'CRITICAL_FAILURE', lastTriggeredAt: new Date() } as never);
    const full = await db.alertRule.findUniqueOrThrow({
      where: { id: r.id },
      include: { project: { select: { id: true, orgId: true, slackWebhookEnc: true, name: true } } },
    });
    expect(
      await fireAlert(deps(), full, { title: 't', message: 'm', path: '/', dedupeKey: 'test:1' }, { test: true }),
    ).toBe(true);
    expect((await db.alertRule.findUniqueOrThrow({ where: { id: r.id } })).lastTriggeredAt?.getTime()).toBe(
      full.lastTriggeredAt?.getTime(),
    );
  });
});

describe('windowed alerts (every minute)', () => {
  it('ERROR_RATE fires above the threshold with enough volume', async () => {
    await rule({ type: 'ERROR_RATE', threshold: 30 });
    const events = [];
    for (let i = 0; i < 7; i++) events.push({ type: 'job.succeeded', job: job(`s${i}`), attempt: 1 });
    for (let i = 0; i < 3; i++)
      events.push({ type: 'job.failed', job: job(`f${i}`), attempt: 1, error: { type: 'E', message: 'x' } });
    await ingestBatch(db, ctx, events);
    expect(await evaluatePeriodicAlerts(deps())).toBe(1);
    expect((await db.notification.findFirstOrThrow()).title).toBe('30.0% of jobs are failing');
    expect(await evaluatePeriodicAlerts(deps())).toBe(0); // cooldown
  });

  it('REPEATED_FAILURE, QUEUE_BACKLOG and WORKER_HEALTH fire on their conditions', async () => {
    await rule({ type: 'REPEATED_FAILURE', threshold: 2 });
    await rule({ type: 'QUEUE_BACKLOG', threshold: 1, windowMinutes: 1 });
    await rule({ type: 'WORKER_HEALTH', threshold: 1, windowMinutes: 1 });
    await failedJob(db, ctx);
    await failedJob(db, ctx);
    await ingestEvent(db, ctx, {
      type: 'job.enqueued',
      job: job('stuck'),
      timestamp: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    const waiting = await failedJob(db, ctx);
    await db.agentCommand.create({
      data: {
        projectId: project.id,
        jobId: waiting.id,
        attemptNumber: 2,
        expiresAt: new Date(Date.now() + 1e9),
        createdAt: new Date(Date.now() - 5 * 60_000),
      },
    });
    expect(await evaluatePeriodicAlerts(deps())).toBe(3);
    const titles = (await db.notification.findMany()).map((n) => n.title).sort();
    expect(titles).toEqual(['1 jobs waiting over 1 min', '3 jobs failed in 15 min', 'No agent is picking up retries']);
  });

  it('RECOVERY_COMPLETE fires when a bulk operation finishes', async () => {
    await rule({ type: 'RECOVERY_COMPLETE', severity: 'INFO' });
    await failedJob(db, ctx);
    const bulk = await createBulkOperation(db, actor, scope, { kind: 'CANCEL', filter: {} });
    await runBulkChunk(db, bulk.id);
    const msg = await db.outboxMessage.findFirstOrThrow({
      where: { topic: ALERT_TOPIC, dedupeKey: `alert.bulk.${bulk.id}` },
    });
    expect(await onRecoveryComplete(deps(), msg.payload as { projectId: string; bulkId: string })).toBe(1);
    expect((await db.notification.findFirstOrThrow()).body).toBe('1 of 1 jobs cancelled, 0 skipped.');
  });
});
