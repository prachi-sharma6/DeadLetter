import type { Db, Prisma } from '@deadletter/db';
import type { JobStatus } from '@deadletter/shared';
import { NotFoundError } from '../errors';
import { jobFilterWhere } from '../recovery/bulk';

export interface JobListQuery {
  status?: JobStatus[];
  queue?: string;
  type?: string;
  errorGroupId?: string;
  q?: string;
  cursor?: string;
  limit: number;
}

/** Newest first, keyset-paginated on the time-ordered id (stable under concurrent inserts, no OFFSET scans). */
export async function listJobs(db: Db, projectId: string, query: JobListQuery) {
  const where: Prisma.JobWhereInput = {
    AND: [
      jobFilterWhere(projectId, query),
      ...(query.cursor ? [{ id: { lt: query.cursor } }] : []),
      ...(query.q ? [{ OR: [{ externalId: { startsWith: query.q } }, { name: { startsWith: query.q } }] }] : []),
    ],
  };
  const rows = await db.job.findMany({
    where,
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    include: { queue: { select: { name: true } } },
  });
  const items = rows.slice(0, query.limit).map((j) => ({
    id: j.id,
    externalId: j.externalId,
    queue: j.queue.name,
    name: j.name,
    type: j.type,
    status: j.status,
    mode: j.mode,
    attemptCount: j.attemptCount,
    maxAttempts: j.maxAttempts,
    lastErrorType: j.lastErrorType,
    lastErrorMessage: j.lastErrorMessage,
    nextAttemptAt: j.nextAttemptAt,
    createdAt: j.createdAt,
    finishedAt: j.finishedAt,
  }));
  return { items, nextCursor: rows.length > query.limit ? items.at(-1)!.id : null };
}

/** Everything the job page shows: attempts, timeline, payload (redacted), recovery history and replays. */
export async function getJobDetail(db: Db, projectId: string, jobId: string) {
  const job = await db.job.findFirst({
    where: { id: jobId, projectId },
    include: {
      queue: { select: { id: true, name: true } },
      payload: true,
      attempts: { orderBy: { attemptNumber: 'asc' } },
      events: { orderBy: { createdAt: 'asc' }, take: 500 },
      recoveries: { orderBy: { createdAt: 'desc' }, take: 50 },
      replays: { select: { id: true, externalId: true, status: true, createdAt: true }, take: 50 },
      commands: {
        where: { status: { in: ['PENDING', 'LEASED'] } },
        select: { id: true, status: true, attemptNumber: true },
      },
    },
  });
  if (!job) throw new NotFoundError('Job');
  const { payload, ...rest } = job;
  return {
    ...rest,
    payload: payload
      ? { data: payload.data, sizeBytes: payload.sizeBytes, result: payload.result }
      : { data: null, sizeBytes: 0, result: null },
  };
}
