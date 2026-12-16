import type { Db } from '@deadletter/db';
import { JOB_STATUSES, type JobStatus } from '@deadletter/shared';
import { errorGroupRecentCounts } from '../analytics/query';

const DAY = 86_400_000;

/**
 * Project home page: live counts per status, the last 24 hours, the newest failures, the noisiest errors and how far
 * setup has come. Every query is bounded by indexes on (projectId, status/createdAt); dashboards never scan raw jobs
 * beyond that (per-minute rollups for longer ranges arrive with analytics).
 */
export async function projectOverview(db: Db, projectId: string, now = new Date()) {
  const since = new Date(now.getTime() - DAY);
  const [byStatus, last24h, recentFailures, topErrors, apiKeys, firstJob, project] = await Promise.all([
    db.job.groupBy({ by: ['status'], where: { projectId }, _count: { _all: true } }),
    // last 24 h from the minute rollups: a few thousand rows instead of every job
    db.jobStatsMinute.aggregate({
      where: { projectId, bucket: { gte: since } },
      _sum: { created: true, deadLettered: true, succeeded: true },
    }),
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
    last24h: {
      created: last24h._sum.created ?? 0,
      failed: last24h._sum.deadLettered ?? 0,
      completed: last24h._sum.succeeded ?? 0,
    },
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
  const page = rows.slice(0, query.limit);
  const recent = await errorGroupRecentCounts(
    db,
    page.map((g) => g.id),
  );
  const dayAgo = Date.now() - 86_400_000;
  const items = page.map(({ _count, ...g }) => {
    const r = recent.get(g.id) ?? { last24h: 0, prev24h: 0 };
    return {
      ...g,
      jobs: _count.jobs,
      last24h: r.last24h,
      prev24h: r.prev24h,
      /** first seen in the last 24 h */
      isNew: g.firstSeenAt.getTime() >= dayAgo,
      /** more failures in the last 24 h than in the 24 h before, and at least 3 */
      rising: r.last24h >= 3 && r.last24h > r.prev24h,
    };
  });
  return { items, nextCursor: rows.length > query.limit ? items.at(-1)!.id : null };
}
