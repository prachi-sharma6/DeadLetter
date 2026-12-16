import type { Db } from '@deadletter/db';
import { JOB_STATUSES, type JobStatus } from '@deadletter/shared';

const DAY = 86_400_000;

/**
 * Project home page: live counts per status, the last 24 hours, the newest failures, the noisiest errors and how far
 * setup has come. Every query is bounded by indexes on (projectId, status/createdAt); dashboards never scan raw jobs
 * beyond that (per-minute rollups for longer ranges arrive with analytics).
 */
export async function projectOverview(db: Db, projectId: string, now = new Date()) {
  const since = new Date(now.getTime() - DAY);
  const [byStatus, created24h, failed24h, completed24h, recentFailures, topErrors, apiKeys, firstJob, project] =
    await Promise.all([
      db.job.groupBy({ by: ['status'], where: { projectId }, _count: { _all: true } }),
      db.job.count({ where: { projectId, createdAt: { gte: since } } }),
      db.job.count({ where: { projectId, status: { in: ['FAILED', 'DEAD_LETTER'] }, updatedAt: { gte: since } } }),
      db.job.count({ where: { projectId, status: 'COMPLETED', finishedAt: { gte: since } } }),
      db.job.findMany({
        where: { projectId, status: { in: ['FAILED', 'DEAD_LETTER'] } },
        orderBy: { updatedAt: 'desc' },
        take: 6,
        select: {
          id: true,
          externalId: true,
          name: true,
          status: true,
          attemptCount: true,
          lastErrorType: true,
          lastErrorMessage: true,
          updatedAt: true,
          queue: { select: { name: true } },
        },
      }),
      db.errorGroup.findMany({
        where: { projectId, lastSeenAt: { gte: new Date(now.getTime() - 7 * DAY) } },
        orderBy: { occurrences: 'desc' },
        take: 5,
        select: { id: true, title: true, occurrences: true, lastSeenAt: true, queueName: true, jobType: true },
      }),
      db.apiKey.count({ where: { projectId, revokedAt: null } }),
      db.job.findFirst({ where: { projectId }, orderBy: { id: 'asc' }, select: { createdAt: true } }),
      db.project.findUniqueOrThrow({
        where: { id: projectId },
        select: { recoveryMode: true, webhookUrl: true, webhookSecretEnc: true },
      }),
    ]);
  const counts = Object.fromEntries(JOB_STATUSES.map((s) => [s, 0])) as Record<JobStatus, number>;
  for (const row of byStatus) counts[row.status] = row._count._all;
  return {
    counts,
    total: Object.values(counts).reduce((a, b) => a + b, 0),
    last24h: { created: created24h, failed: failed24h, completed: completed24h },
    recentFailures: recentFailures.map(({ queue, ...j }) => ({ ...j, queue: queue.name })),
    topErrors,
    setup: {
      apiKeys,
      firstJobAt: firstJob?.createdAt ?? null,
      recoveryMode: project.recoveryMode,
      webhookReady: Boolean(project.webhookUrl && project.webhookSecretEnc),
    },
  };
}

/** Error groups, most recently seen first, with keyset pagination on (lastSeenAt, id). */
export async function listErrorGroups(db: Db, projectId: string, query: { cursor?: string; limit: number }) {
  const cursor = query.cursor
    ? await db.errorGroup.findFirst({ where: { id: query.cursor, projectId }, select: { id: true, lastSeenAt: true } })
    : null;
  const rows = await db.errorGroup.findMany({
    where: {
      projectId,
      ...(cursor
        ? { OR: [{ lastSeenAt: { lt: cursor.lastSeenAt } }, { lastSeenAt: cursor.lastSeenAt, id: { lt: cursor.id } }] }
        : {}),
    },
    orderBy: [{ lastSeenAt: 'desc' }, { id: 'desc' }],
    take: query.limit + 1,
    select: {
      id: true,
      title: true,
      errorType: true,
      sampleMessage: true,
      sampleStack: true,
      queueName: true,
      jobType: true,
      occurrences: true,
      firstSeenAt: true,
      lastSeenAt: true,
      _count: { select: { jobs: true } },
    },
  });
  const items = rows.slice(0, query.limit).map(({ _count, ...g }) => ({ ...g, jobs: _count.jobs }));
  return { items, nextCursor: rows.length > query.limit ? items.at(-1)!.id : null };
}
