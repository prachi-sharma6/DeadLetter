import type { Db } from '@deadletter/db';
import type { JobView } from '@deadletter/shared';
import { NotFoundError } from '../errors';

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/** A job as the public API shows it, looked up by the customer's own id. Scoped to the project, so ids of other
 * projects are simply "not found". */
export async function getJobByExternalId(db: Db, projectId: string, externalId: string): Promise<JobView> {
  const job = await db.job.findUnique({
    where: { projectId_externalId: { projectId, externalId } },
    include: { queue: { select: { name: true } }, attempts: { orderBy: { attemptNumber: 'asc' }, take: 100 } },
  });
  if (!job) throw new NotFoundError('Job');
  return {
    id: job.id,
    externalId: job.externalId,
    queue: job.queue.name,
    name: job.name,
    type: job.type,
    status: job.status,
    attemptCount: job.attemptCount,
    maxAttempts: job.maxAttempts,
    lastError:
      job.lastErrorType || job.lastErrorMessage ? { type: job.lastErrorType, message: job.lastErrorMessage } : null,
    createdAt: job.createdAt.toISOString(),
    firstStartedAt: iso(job.firstStartedAt),
    finishedAt: iso(job.finishedAt),
    nextAttemptAt: iso(job.nextAttemptAt),
    attempts: job.attempts.map((a) => ({
      attempt: a.attemptNumber,
      status: a.status,
      startedAt: a.startedAt.toISOString(),
      finishedAt: iso(a.finishedAt),
      durationMs: a.durationMs,
      errorType: a.errorType,
      errorMessage: a.errorMessage,
    })),
  };
}
