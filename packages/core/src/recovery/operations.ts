import {
  isUniqueViolation,
  type Job,
  type Prisma,
  type PrismaClient,
  type Project,
  type RecoveryOperation,
} from '@deadletter/db';
import {
  MANUAL_RETRY_FROM,
  PLAN_LIMITS,
  REPLAYABLE_STATUSES,
  TERMINAL_STATUSES,
  containsRedacted,
  redactValue,
  shapeMismatches,
  type JobStatus,
  type Plan,
} from '@deadletter/shared';
import { writeAudit } from '../audit';
import {
  BadRequestError,
  DomainError,
  IdempotencyKeyReusedError,
  InvalidStateError,
  NotFoundError,
  QuotaExceededError,
} from '../errors';
import { canonicalJson, sha256Hex, uuidv7 } from '../ids';
import { queueIdFor } from '../ingest/report';
import { consumeDailyJobQuota } from '../quota';
import { cancelOpenCommands, endRun, finishRunOperation, scheduleAttempt } from './dispatch';
import { notifyJobChange } from '../realtime';
import { retryConfigFor } from './policies';

/** Who asked: a user (`user:<id>`), an API key (`apikey:<prefix>`) or the system. */
export interface RecoveryActor {
  label: string;
  requestId?: string;
  ip?: string;
}

/** The project a recovery request acts on, with its organization's plan. */
export interface RecoveryScope {
  project: Project;
  org: { id: string; plan: Plan };
}

export const publicOperation = (op: RecoveryOperation) => ({
  id: op.id,
  kind: op.kind,
  status: op.status,
  jobId: op.jobId,
  attemptNumber: op.attemptNumber,
  resultJobId: op.resultJobId,
  actor: op.actor,
  note: op.note,
  error: op.error,
  createdAt: op.createdAt,
  finishedAt: op.finishedAt,
});

const jobSummary = (j: Job) => ({
  id: j.id,
  externalId: j.externalId,
  status: j.status,
  attemptCount: j.attemptCount,
  nextAttemptAt: j.nextAttemptAt,
});

/** Retries, replays and managed jobs need somewhere to run. */
export function assertExecutor(project: Project) {
  if (project.recoveryMode === 'PUSH' && (!project.webhookUrl || !project.webhookSecretEnc)) {
    throw new BadRequestError(
      'EXECUTOR_NOT_CONFIGURED',
      'Push mode needs a webhook URL and signing secret. Set them in project settings or switch to pull mode.',
    );
  }
}

async function lockJob(tx: Prisma.TransactionClient, projectId: string, jobId: string): Promise<Job> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "Job" WHERE "id" = ${jobId}::uuid AND "projectId" = ${projectId}::uuid FOR UPDATE`;
  if (!rows[0]) throw new NotFoundError('Job');
  return tx.job.findUniqueOrThrow({ where: { id: jobId } });
}

/** Compare-and-swap update of a locked job; the version check guards against writes that skipped the lock. */
async function updateLocked(tx: Prisma.TransactionClient, job: Job, data: Prisma.JobUpdateManyMutationInput) {
  const r = await tx.job.updateMany({
    where: { id: job.id, version: job.version },
    data: { ...data, version: { increment: 1 } },
  });
  if (r.count !== 1) throw new DomainError('CONCURRENT_UPDATE', 409, 'Job changed while applying the request');
  return tx.job.findUniqueOrThrow({ where: { id: job.id } });
}

async function timeline(
  tx: Prisma.TransactionClient,
  job: Job,
  actor: RecoveryActor,
  type: string,
  message: string,
  data: Record<string, unknown> = {},
) {
  await tx.jobEvent.create({
    data: {
      jobId: job.id,
      projectId: job.projectId,
      type,
      message,
      data: data as Prisma.InputJsonValue,
      actor: actor.label,
    },
  });
}

/**
 * Run `body` in a transaction keyed by an idempotency key. A repeated key returns the operation it created the first
 * time (a double-clicked button or a retried request), even when both arrive at once.
 */
async function idempotent<T>(
  db: PrismaClient,
  projectId: string,
  key: string | undefined,
  match: (op: RecoveryOperation) => boolean,
  replay: (tx: Prisma.TransactionClient, op: RecoveryOperation) => Promise<T>,
  body: (tx: Prisma.TransactionClient, key: string) => Promise<T>,
): Promise<T> {
  const find = (tx: Prisma.TransactionClient) =>
    key
      ? tx.recoveryOperation.findUnique({ where: { projectId_idempotencyKey: { projectId, idempotencyKey: key } } })
      : null;
  const run = () =>
    db.$transaction(
      async (tx) => {
        const existing = await find(tx);
        if (existing) {
          if (!match(existing)) throw new IdempotencyKeyReusedError();
          return replay(tx, existing);
        }
        return body(tx, key ?? `auto:${uuidv7()}`);
      },
      { timeout: 15_000, maxWait: 10_000 },
    );
  try {
    return await run();
  } catch (err) {
    // Lost a race with a request carrying the same key: it either hit the unique key or, having waited for the job
    // lock, found the job already changed by the winner. Either way the winner's operation is the answer.
    if (key && (isUniqueViolation(err, ['idempotencyKey']) || err instanceof DomainError)) {
      const winner = await db.recoveryOperation.findUnique({
        where: { projectId_idempotencyKey: { projectId, idempotencyKey: key } },
      });
      if (winner) {
        if (!match(winner)) throw new IdempotencyKeyReusedError();
        return db.$transaction((tx) => replay(tx, winner));
      }
    }
    throw err;
  }
}

function retryRefusal(status: JobStatus): string {
  if (status === 'COMPLETED') return 'This job succeeded. Use replay to run it again.';
  if (status === 'CANCELLED') return 'This job was cancelled. Use replay to run it again.';
  return `This job is ${status} and already running or scheduled to run.`;
}

/**
 * Manual retry: run a FAILED or DEAD_LETTER job once more through the project's executor. Starts a new run, so the
 * retry policy's automatic retries apply again from this attempt.
 */
async function retryJobTx(
  db: PrismaClient,
  actor: RecoveryActor,
  scope: RecoveryScope,
  jobId: string,
  input: { idempotencyKey?: string; note?: string; bulkId?: string } = {},
) {
  const projectId = scope.project.id;
  return idempotent(
    db,
    projectId,
    input.idempotencyKey,
    (op) => op.kind === 'RETRY' && op.jobId === jobId,
    async (tx, op) => ({
      operation: publicOperation(op),
      job: jobSummary(await tx.job.findUniqueOrThrow({ where: { id: jobId } })),
      replayed: true,
    }),
    async (tx, key) => {
      const job = await lockJob(tx, projectId, jobId);
      if (!MANUAL_RETRY_FROM.includes(job.status)) {
        throw new InvalidStateError(retryRefusal(job.status), { status: job.status });
      }
      assertExecutor(scope.project);
      const attemptNumber = job.attemptCount + 1;
      const op = await tx.recoveryOperation.create({
        data: {
          projectId,
          jobId,
          kind: 'RETRY',
          status: 'RUNNING',
          idempotencyKey: key,
          actor: actor.label,
          note: input.note,
          attemptNumber,
          bulkId: input.bulkId,
        },
      });
      const cols = await scheduleAttempt(tx, {
        jobId,
        attemptNumber,
        trigger: 'MANUAL_RETRY',
        at: new Date(),
        newRun: { recoveryOpId: op.id },
      });
      const updated = await updateLocked(tx, job, { ...cols, status: 'RETRYING', finishedAt: null });
      await timeline(tx, job, actor, 'recovery.retry', `Manual retry requested (attempt ${attemptNumber})`, {
        operationId: op.id,
        ...(input.note ? { note: input.note } : {}),
      });
      await writeAudit(tx, actor, {
        action: 'job.retry',
        orgId: scope.org.id,
        projectId,
        targetType: 'job',
        targetId: jobId,
        metadata: { attemptNumber, operationId: op.id },
      });
      return { operation: publicOperation(op), job: jobSummary(updated), replayed: false };
    },
  );
}

/** Cancel a job that has not finished. A running attempt may still complete in your runtime; the job stays cancelled. */
async function cancelJobTx(
  db: PrismaClient,
  actor: RecoveryActor,
  scope: RecoveryScope,
  jobId: string,
  input: { reason?: string; bulkId?: string } = {},
) {
  return db.$transaction(async (tx) => {
    const job = await lockJob(tx, scope.project.id, jobId);
    if (TERMINAL_STATUSES.includes(job.status)) {
      throw new InvalidStateError(`This job is already ${job.status}.`, { status: job.status });
    }
    const updated = await updateLocked(tx, job, {
      status: 'CANCELLED',
      finishedAt: new Date(),
      nextAttemptAt: null,
      ...endRun,
    });
    await cancelOpenCommands(tx, job.id);
    await finishRunOperation(tx, job.runRecoveryOpId, 'CANCELLED');
    const op = await tx.recoveryOperation.create({
      data: {
        projectId: scope.project.id,
        jobId,
        kind: 'CANCEL',
        status: 'SUCCEEDED',
        idempotencyKey: `auto:${uuidv7()}`,
        actor: actor.label,
        note: input.reason,
        finishedAt: new Date(),
        bulkId: input.bulkId,
      },
    });
    await timeline(tx, job, actor, 'recovery.cancel', input.reason ? `Cancelled: ${input.reason}` : 'Cancelled');
    await writeAudit(tx, actor, {
      action: 'job.cancel',
      orgId: scope.org.id,
      projectId: scope.project.id,
      targetType: 'job',
      targetId: jobId,
    });
    return { operation: publicOperation(op), job: jobSummary(updated) };
  });
}

/**
 * Stop an automatic retry DeadLetter has scheduled but not started. The job goes back to FAILED. Retries your own
 * job runner schedules (reported jobs) must be stopped there.
 */
async function cancelPendingRetryTx(db: PrismaClient, actor: RecoveryActor, scope: RecoveryScope, jobId: string) {
  return db.$transaction(async (tx) => {
    const job = await lockJob(tx, scope.project.id, jobId);
    if (job.status !== 'RETRYING') {
      throw new InvalidStateError(`No retry is pending: this job is ${job.status}.`, { status: job.status });
    }
    if (job.dispatchedAttempt === null) {
      throw new InvalidStateError('This retry is scheduled by your own job runner; cancel it there.');
    }
    const updated = await updateLocked(tx, job, {
      status: 'FAILED',
      finishedAt: new Date(),
      nextAttemptAt: null,
      ...endRun,
    });
    await cancelOpenCommands(tx, job.id);
    await finishRunOperation(tx, job.runRecoveryOpId, 'CANCELLED');
    await timeline(
      tx,
      job,
      actor,
      'recovery.retry_cancelled',
      `Pending retry (attempt ${job.dispatchedAttempt}) cancelled`,
    );
    return { job: jobSummary(updated) };
  });
}

function preparePayload(scope: RecoveryScope, payload: unknown) {
  const limit = PLAN_LIMITS[scope.org.plan].maxPayloadBytes;
  const size = Buffer.byteLength(canonicalJson(payload) ?? '', 'utf8');
  if (size > limit) {
    throw new DomainError('PAYLOAD_TOO_LARGE', 413, `payload is ${size} bytes; your plan allows ${limit}`);
  }
  const data = redactValue(payload, { extraKeys: scope.project.redactKeys }) as Prisma.InputJsonValue;
  const json = canonicalJson(data);
  return { data, sizeBytes: Buffer.byteLength(json, 'utf8'), sha256: sha256Hex(json) };
}

async function consumeJobQuota(tx: Prisma.TransactionClient, scope: RecoveryScope) {
  const q = await consumeDailyJobQuota(tx, {
    projectId: scope.project.id,
    amount: 1,
    limit: PLAN_LIMITS[scope.org.plan].jobsPerProjectPerDay,
  });
  if (!q.allowed) throw new QuotaExceededError(`Daily job limit reached (${q.limit} new jobs per project per UTC day)`);
}

/**
 * Replay: run a finished job again as a new job (the original's history is never rewritten). Replaying a job that
 * already succeeded must be allowed in project settings and acknowledged per request, because it may repeat side
 * effects. An override payload must keep the original's shape unless `allowShapeChange` is set.
 */
async function replayJobTx(
  db: PrismaClient,
  actor: RecoveryActor,
  scope: RecoveryScope,
  jobId: string,
  input: {
    idempotencyKey?: string;
    note?: string;
    payload?: unknown;
    acknowledgeCompleted?: boolean;
    allowShapeChange?: boolean;
  } = {},
) {
  const projectId = scope.project.id;
  return idempotent(
    db,
    projectId,
    input.idempotencyKey,
    (op) => op.kind === 'REPLAY' && op.jobId === jobId,
    async (tx, op) => ({
      operation: publicOperation(op),
      job: jobSummary(await tx.job.findUniqueOrThrow({ where: { id: op.resultJobId ?? jobId } })),
      replayed: true,
    }),
    async (tx, key) => {
      const src = await lockJob(tx, projectId, jobId);
      if (!REPLAYABLE_STATUSES.includes(src.status)) {
        throw new InvalidStateError(`Only finished jobs can be replayed; this job is ${src.status}.`, {
          status: src.status,
        });
      }
      if (src.status === 'COMPLETED') {
        if (!scope.project.replayCompletedAllowed) {
          throw new DomainError(
            'REPLAY_COMPLETED_DISABLED',
            409,
            'Replaying jobs that succeeded is turned off for this project (Project settings).',
          );
        }
        if (!input.acknowledgeCompleted) {
          throw new BadRequestError(
            'ACKNOWLEDGEMENT_REQUIRED',
            'This job already succeeded; running it again may repeat its side effects. Confirm with acknowledgeCompleted.',
          );
        }
      }
      const stored = await tx.jobPayload.findUnique({ where: { jobId } });
      let payload: unknown;
      if (input.payload !== undefined) {
        const diff = stored?.data != null && !input.allowShapeChange ? shapeMismatches(stored.data, input.payload) : [];
        if (diff.length) {
          throw new BadRequestError(
            'PAYLOAD_SHAPE_MISMATCH',
            `The new payload differs from the original: ${diff.join('; ')}`,
            {
              differences: diff,
            },
          );
        }
        payload = input.payload;
      } else {
        if (stored?.data == null) {
          throw new BadRequestError('NO_PAYLOAD', 'This job has no stored payload; send the payload to replay with.');
        }
        if (containsRedacted(stored.data)) {
          throw new BadRequestError(
            'PAYLOAD_REDACTED',
            'The stored payload has redacted fields; send the full payload to replay with.',
          );
        }
        payload = stored.data;
      }
      assertExecutor(scope.project);
      const prepared = preparePayload(scope, payload);
      await consumeJobQuota(tx, scope);
      const { config } = await retryConfigFor(tx, projectId, {
        queueName: (await tx.queue.findUniqueOrThrow({ where: { id: src.queueId } })).name,
        type: src.type,
      });
      const op = await tx.recoveryOperation.create({
        data: {
          projectId,
          jobId,
          kind: 'REPLAY',
          status: 'RUNNING',
          idempotencyKey: key,
          actor: actor.label,
          note: input.note,
        },
      });
      const copy = await tx.job.create({
        data: {
          projectId,
          queueId: src.queueId,
          externalId: `${src.externalId.slice(0, 170)}:replay:${op.id.slice(-12)}`,
          name: src.name,
          type: src.type,
          mode: 'MANAGED',
          maxAttempts: config.maxAttempts,
          priority: src.priority,
          metadata: src.metadata as Prisma.InputJsonValue,
          replayOfId: src.id,
          payload: { create: prepared },
        },
      });
      const cols = await scheduleAttempt(tx, {
        jobId: copy.id,
        attemptNumber: 1,
        trigger: 'REPLAY',
        at: new Date(),
        newRun: { recoveryOpId: op.id },
      });
      const scheduled = await updateLocked(tx, copy, cols);
      const finished = await tx.recoveryOperation.update({ where: { id: op.id }, data: { resultJobId: copy.id } });
      await timeline(tx, src, actor, 'recovery.replay', `Replayed as a new job`, {
        replayJobId: copy.id,
        operationId: op.id,
      });
      await timeline(tx, copy, actor, 'job.created', `Created as a replay of ${src.externalId}`, { replayOf: src.id });
      await writeAudit(tx, actor, {
        action: 'job.replay',
        orgId: scope.org.id,
        projectId,
        targetType: 'job',
        targetId: jobId,
        metadata: { replayJobId: copy.id, payloadOverridden: input.payload !== undefined },
      });
      return { operation: publicOperation(finished), job: jobSummary(scheduled), replayed: false };
    },
  );
}

/**
 * Submit a job for DeadLetter to run (MANAGED mode) through the project's executor, with the retry policy deciding
 * retries. Submitting the same id again returns the existing job; the same id with a different payload is a conflict.
 */
async function submitManagedJobTx(
  db: PrismaClient,
  actor: RecoveryActor,
  scope: RecoveryScope,
  input: {
    id: string;
    queue: string;
    name: string;
    type?: string;
    payload?: unknown;
    metadata?: Record<string, unknown>;
    priority?: number;
    runAt?: string;
  },
) {
  const projectId = scope.project.id;
  const prepared = input.payload === undefined ? null : preparePayload(scope, input.payload);
  return db.$transaction(async (tx) => {
    const existing = await tx.job.findUnique({
      where: { projectId_externalId: { projectId, externalId: input.id } },
      include: { payload: { select: { sha256: true } } },
    });
    if (existing) {
      if ((existing.payload?.sha256 ?? null) !== (prepared?.sha256 ?? null)) {
        throw new DomainError('JOB_ID_CONFLICT', 409, 'A job with this id already exists with a different payload');
      }
      return { job: jobSummary(existing), created: false };
    }
    assertExecutor(scope.project);
    await consumeJobQuota(tx, scope);
    const queueId = await queueIdFor(tx, { projectId, plan: scope.org.plan }, input.queue);
    const type = input.type ?? input.name;
    const { config } = await retryConfigFor(tx, projectId, { queueName: input.queue, type });
    const job = await tx.job.create({
      data: {
        projectId,
        queueId,
        externalId: input.id,
        name: input.name,
        type,
        mode: 'MANAGED',
        maxAttempts: config.maxAttempts,
        priority: input.priority ?? 0,
        metadata: redactValue(input.metadata ?? {}, { extraKeys: scope.project.redactKeys }) ?? {},
        ...(prepared ? { payload: { create: prepared } } : {}),
      },
    });
    const at = input.runAt ? new Date(input.runAt) : new Date();
    const cols = await scheduleAttempt(tx, {
      jobId: job.id,
      attemptNumber: 1,
      trigger: 'INITIAL',
      at,
      newRun: { recoveryOpId: null },
    });
    const scheduled = await updateLocked(tx, job, cols);
    await timeline(
      tx,
      job,
      actor,
      'job.enqueued',
      'Submitted to DeadLetter',
      input.runAt ? { runAt: input.runAt } : {},
    );
    return { job: jobSummary(scheduled), created: true };
  });
}

/** Tell live dashboards which jobs changed, once the change has committed. */
function notified<R extends { job: { id: string } }>(scope: RecoveryScope, result: R, ...alsoChanged: string[]): R {
  notifyJobChange(scope.project.id, result.job.id);
  for (const id of alsoChanged) notifyJobChange(scope.project.id, id);
  return result;
}

export const retryJob: typeof retryJobTx = async (db, actor, scope, jobId, input) =>
  notified(scope, await retryJobTx(db, actor, scope, jobId, input));
export const cancelJob: typeof cancelJobTx = async (db, actor, scope, jobId, input) =>
  notified(scope, await cancelJobTx(db, actor, scope, jobId, input));
export const cancelPendingRetry: typeof cancelPendingRetryTx = async (db, actor, scope, jobId) =>
  notified(scope, await cancelPendingRetryTx(db, actor, scope, jobId));
export const replayJob: typeof replayJobTx = async (db, actor, scope, jobId, input) =>
  notified(scope, await replayJobTx(db, actor, scope, jobId, input), jobId);
export const submitManagedJob: typeof submitManagedJobTx = async (db, actor, scope, input) =>
  notified(scope, await submitManagedJobTx(db, actor, scope, input));
