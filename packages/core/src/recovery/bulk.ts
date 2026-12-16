import type { BulkOperation, Prisma, PrismaClient } from '@deadletter/db';
import type { JobFilter } from '@deadletter/shared';
import { writeAudit } from '../audit';
import { DomainError, InvalidStateError, NotFoundError } from '../errors';
import { addOutboxMessages } from '../outbox';
import { ALERT_TOPIC, BULK_TOPIC } from './dispatch';
import { cancelJob, retryJob, type RecoveryActor, type RecoveryScope } from './operations';

export const BULK_CHUNK = 50;
/** Concurrent bulk operations per project: keeps one project from monopolising the worker. */
export const MAX_ACTIVE_BULK_PER_PROJECT = 3;

export const publicBulk = (b: BulkOperation) => ({
  id: b.id,
  kind: b.kind,
  status: b.status,
  total: b.total,
  processed: b.processed,
  succeeded: b.succeeded,
  skipped: b.skipped,
  percent: b.total ? Math.round((b.processed / b.total) * 100) : 100,
  filter: b.filter,
  jobIds: b.jobIds.length ? b.jobIds : undefined,
  actor: b.actor,
  createdAt: b.createdAt,
  startedAt: b.startedAt,
  finishedAt: b.finishedAt,
});

/** Prisma filter for a saved job filter (also used by the job list). */
export function jobFilterWhere(projectId: string, f: JobFilter): Prisma.JobWhereInput {
  return {
    projectId,
    ...(f.status?.length ? { status: { in: f.status } } : {}),
    ...(f.queue ? { queue: { name: f.queue } } : {}),
    ...(f.type ? { type: f.type } : {}),
    ...(f.errorGroupId ? { errorGroupId: f.errorGroupId } : {}),
    ...(f.createdAfter || f.createdBefore
      ? {
          createdAt: {
            ...(f.createdAfter ? { gte: new Date(f.createdAfter) } : {}),
            ...(f.createdBefore ? { lte: new Date(f.createdBefore) } : {}),
          },
        }
      : {}),
  };
}

const selection = (b: Pick<BulkOperation, 'projectId' | 'jobIds' | 'filter'>): Prisma.JobWhereInput =>
  b.jobIds.length
    ? { projectId: b.projectId, id: { in: b.jobIds } }
    : jobFilterWhere(b.projectId, (b.filter ?? {}) as JobFilter);

/**
 * Start a bulk retry or cancel. It runs in the background in chunks; each job goes through the same code (and checks)
 * as a single retry/cancel, with an idempotency key per job, so a resumed chunk never acts on a job twice.
 */
export async function createBulkOperation(
  db: PrismaClient,
  actor: RecoveryActor,
  scope: RecoveryScope,
  input: { kind: 'RETRY' | 'CANCEL'; jobIds?: string[]; filter?: JobFilter },
) {
  return db.$transaction(async (tx) => {
    const active = await tx.bulkOperation.count({
      where: { projectId: scope.project.id, status: { in: ['PENDING', 'RUNNING'] } },
    });
    if (active >= MAX_ACTIVE_BULK_PER_PROJECT) {
      throw new DomainError('TOO_MANY_BULK_OPERATIONS', 429, 'Wait for the running bulk operations to finish');
    }
    const base = { projectId: scope.project.id, jobIds: input.jobIds ?? [], filter: input.filter ?? null };
    const total = await tx.job.count({ where: selection(base as BulkOperation) });
    const op = await tx.bulkOperation.create({
      data: {
        projectId: scope.project.id,
        kind: input.kind,
        jobIds: input.jobIds ?? [],
        filter: input.filter ?? undefined,
        total,
        actor: actor.label,
        ...(total === 0 ? { status: 'SUCCEEDED', finishedAt: new Date() } : {}),
      },
    });
    if (total > 0) {
      await addOutboxMessages(tx, [{ topic: BULK_TOPIC, payload: { bulkId: op.id }, dedupeKey: `bulk.${op.id}.0` }]);
    }
    await writeAudit(tx, actor, {
      action: `job.bulk_${input.kind.toLowerCase()}`,
      orgId: scope.org.id,
      projectId: scope.project.id,
      targetType: 'bulk_operation',
      targetId: op.id,
      metadata: { total, byFilter: !input.jobIds },
    });
    return publicBulk(op);
  });
}

export async function getBulkOperation(db: PrismaClient, projectId: string, bulkId: string) {
  const op = await db.bulkOperation.findFirst({ where: { id: bulkId, projectId } });
  if (!op) throw new NotFoundError('Bulk operation');
  return publicBulk(op);
}

export async function cancelBulkOperation(db: PrismaClient, projectId: string, bulkId: string) {
  const r = await db.bulkOperation.updateMany({
    where: { id: bulkId, projectId, status: { in: ['PENDING', 'RUNNING'] } },
    data: { status: 'CANCELLED', finishedAt: new Date() },
  });
  if (r.count === 0) {
    await getBulkOperation(db, projectId, bulkId); // 404 if it does not exist
    throw new InvalidStateError('This bulk operation has already finished');
  }
  return getBulkOperation(db, projectId, bulkId);
}

/**
 * Process the next chunk (worker). Jobs are taken in id order after the saved cursor, so a crash or redelivery
 * resumes exactly where the last committed chunk ended. Returns whether more chunks follow.
 */
export async function runBulkChunk(db: PrismaClient, bulkId: string, chunk = BULK_CHUNK): Promise<{ more: boolean }> {
  const op = await db.bulkOperation.findUnique({
    where: { id: bulkId },
    include: { project: { include: { org: { select: { id: true, plan: true } } } } },
  });
  if (!op || (op.status !== 'PENDING' && op.status !== 'RUNNING')) return { more: false };
  if (op.status === 'PENDING') {
    await db.bulkOperation.update({ where: { id: bulkId }, data: { status: 'RUNNING', startedAt: new Date() } });
  }
  const { org, ...project } = op.project;
  const scope: RecoveryScope = { project, org };
  const actor: RecoveryActor = { label: op.actor };

  const jobs = await db.job.findMany({
    where: { AND: [selection(op), ...(op.cursor ? [{ id: { gt: op.cursor } }] : [])] },
    orderBy: { id: 'asc' },
    take: chunk,
    select: { id: true },
  });
  let succeeded = 0;
  for (const { id } of jobs) {
    // Stop promptly if someone cancelled the bulk operation meanwhile.
    if (
      (await db.bulkOperation.findUnique({ where: { id: bulkId }, select: { status: true } }))?.status === 'CANCELLED'
    ) {
      return { more: false };
    }
    try {
      if (op.kind === 'RETRY') {
        await retryJob(db, actor, scope, id, { idempotencyKey: `bulk:${bulkId}:${id}`, bulkId });
      } else {
        await cancelJob(db, actor, scope, id, { reason: 'Bulk cancel', bulkId });
      }
      succeeded++;
    } catch (err) {
      if (!(err instanceof DomainError)) throw err; // not eligible (wrong status, ...): counted as skipped
    }
  }
  const more = jobs.length === chunk;
  await db.$transaction(async (tx) => {
    await tx.bulkOperation.update({
      where: { id: bulkId },
      data: {
        processed: { increment: jobs.length },
        succeeded: { increment: succeeded },
        skipped: { increment: jobs.length - succeeded },
        cursor: jobs.at(-1)?.id ?? op.cursor,
        ...(more ? {} : { status: 'SUCCEEDED', finishedAt: new Date() }),
      },
    });
    if (more) {
      await addOutboxMessages(tx, [
        { topic: BULK_TOPIC, payload: { bulkId }, dedupeKey: `bulk.${bulkId}.${op.processed + jobs.length}` },
      ]);
    } else {
      // "Recovery complete" alert rules hear about it.
      await addOutboxMessages(tx, [
        {
          topic: ALERT_TOPIC,
          payload: { kind: 'recovery.complete', projectId: op.projectId, bulkId },
          dedupeKey: `alert.bulk.${bulkId}`,
        },
      ]);
    }
  });
  return { more };
}
