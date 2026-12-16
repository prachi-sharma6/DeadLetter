import type { PrismaClient } from '@deadletter/db';
import { PLAN_LIMITS } from '@deadletter/shared';
import { addOutboxMessages } from '../outbox';
import { failAttempt } from './commands';
import { ATTEMPT_TOPIC, attemptDedupeKey } from './dispatch';
import { lostAfterMs } from './execute';

/** How long a due attempt may wait unclaimed before the reconciler assumes its queue message was lost. */
export const DISPATCH_GRACE_MS = 60_000;

/**
 * Re-dispatch owned attempts whose queue message vanished (Redis flushed or failed over, a message dropped). Postgres
 * is the source of truth: an attempt that is due, unclaimed and has no pending outbox message or agent command gets a
 * fresh message. A duplicate is harmless: the worker's claim check runs each attempt once.
 */
export async function reconcileDispatches(db: PrismaClient, now = new Date()): Promise<number> {
  const due = await db.job.findMany({
    where: {
      status: { in: ['QUEUED', 'RETRYING'] },
      dispatchedAttempt: { not: null },
      nextAttemptAt: { lt: new Date(now.getTime() - DISPATCH_GRACE_MS) },
    },
    select: { id: true, dispatchedAttempt: true },
    take: 200,
  });
  let redispatched = 0;
  for (const job of due) {
    const n = job.dispatchedAttempt!;
    const [command, pending] = await Promise.all([
      db.agentCommand.findUnique({ where: { jobId_attemptNumber: { jobId: job.id, attemptNumber: n } } }),
      db.outboxMessage.findFirst({
        where: { dispatchedAt: null, dedupeKey: { startsWith: attemptDedupeKey(job.id, n) } },
        select: { id: true },
      }),
    ]);
    if (command || pending) continue; // waiting for an agent, or the outbox has not published it yet
    await addOutboxMessages(db, [
      {
        topic: ATTEMPT_TOPIC,
        payload: { jobId: job.id, attemptNumber: n },
        dedupeKey: attemptDedupeKey(job.id, n, `.r${Math.floor(now.getTime() / 60_000)}`),
      },
    ]);
    redispatched++;
  }
  return redispatched;
}

/**
 * Fail push attempts left RUNNING by a worker that died (process killed mid-delivery and its queue message lost too).
 * The retry policy then decides whether to try again.
 */
export async function recoverLostAttempts(
  db: PrismaClient,
  opts: { isWorkerAlive: (id: string) => Promise<boolean>; webhookTimeoutMs: number; now?: Date },
): Promise<number> {
  const cutoff = new Date((opts.now ?? new Date()).getTime() - lostAfterMs(opts.webhookTimeoutMs));
  const candidates = await db.jobAttempt.findMany({
    where: {
      status: 'RUNNING',
      startedAt: { lt: cutoff },
      job: { status: 'PROCESSING', dispatchedAttempt: { not: null }, project: { recoveryMode: 'PUSH' } },
    },
    select: {
      attemptNumber: true,
      workerId: true,
      job: { select: { id: true, projectId: true, dispatchedAttempt: true } },
    },
    take: 200,
  });
  let recovered = 0;
  for (const a of candidates) {
    if (a.job.dispatchedAttempt !== a.attemptNumber) continue;
    if (a.workerId && (await opts.isWorkerAlive(a.workerId))) continue;
    await failAttempt(
      db,
      a.job,
      a.attemptNumber,
      { type: 'WorkerLost', message: 'The worker delivering this attempt stopped before it finished' },
      { eventId: `dl.${a.job.id}.${a.attemptNumber}.lost` },
    );
    recovered++;
  }
  return recovered;
}

const BATCH = 500;

async function deleteInBatches(run: () => Promise<number>, maxBatches = 20): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxBatches; i++) {
    const n = await run();
    total += n;
    if (n < BATCH) break;
  }
  return total;
}

/**
 * Retention: delete finished jobs (and, by cascade, their attempts, events, payloads and recovery records) after the
 * plan's retention period, plus expired plumbing rows. Bounded per run so it never holds long locks.
 */
export async function pruneRetention(db: PrismaClient, now = new Date()) {
  const days = PLAN_LIMITS.FREE.retentionDays; // every organization is on the free plan today
  const cutoff = new Date(now.getTime() - days * 86_400_000);
  const jobs = await deleteInBatches(
    () =>
      db.$executeRaw`
      DELETE FROM "Job" WHERE "id" IN (
        SELECT "id" FROM "Job"
        WHERE "status" IN ('COMPLETED', 'CANCELLED', 'FAILED', 'DEAD_LETTER') AND "updatedAt" < ${cutoff}
        LIMIT ${BATCH})`,
  );
  const outbox = await deleteInBatches(
    () =>
      db.$executeRaw`
      DELETE FROM "OutboxMessage" WHERE "id" IN (
        SELECT "id" FROM "OutboxMessage" WHERE "dispatchedAt" < ${new Date(now.getTime() - 86_400_000)} LIMIT ${BATCH})`,
  );
  const [idempotency, commands, bulk, groups, sessions, tokens] = await Promise.all([
    db.idempotencyRecord.deleteMany({ where: { expiresAt: { lt: now } } }),
    db.agentCommand.deleteMany({
      where: { status: { in: ['DONE', 'FAILED', 'CANCELLED', 'EXPIRED'] }, updatedAt: { lt: cutoff } },
    }),
    db.bulkOperation.deleteMany({ where: { status: { in: ['SUCCEEDED', 'CANCELLED'] }, finishedAt: { lt: cutoff } } }),
    db.errorGroup.deleteMany({ where: { lastSeenAt: { lt: cutoff }, jobs: { none: {} } } }),
    db.session.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 86_400_000) } } }),
    db.emailToken.deleteMany({ where: { expiresAt: { lt: new Date(now.getTime() - 86_400_000) } } }),
  ]);
  // Rollups and alert history outlive jobs: hourly rows feed the 30-day charts, minute rows only the last day and
  // alert windows (at most 24 h), so they go after a week.
  const month = new Date(now.getTime() - 30 * 86_400_000);
  const [minutes, hours, notifications, deliveries] = await Promise.all([
    db.jobStatsMinute.deleteMany({ where: { bucket: { lt: new Date(now.getTime() - 7 * 86_400_000) } } }),
    db.jobStatsHour.deleteMany({ where: { bucket: { lt: new Date(now.getTime() - 32 * 86_400_000) } } }),
    db.notification.deleteMany({ where: { createdAt: { lt: month } } }),
    db.alertDelivery.deleteMany({ where: { createdAt: { lt: month } } }),
  ]);
  return {
    jobs,
    stats: minutes.count + hours.count,
    notifications: notifications.count,
    alertDeliveries: deliveries.count,
    outbox,
    idempotency: idempotency.count,
    commands: commands.count,
    bulk: bulk.count,
    errorGroups: groups.count,
    sessions: sessions.count,
    emailTokens: tokens.count,
  };
}
