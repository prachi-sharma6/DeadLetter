import { isUniqueViolation, type Db, type Prisma, type PrismaClient } from '@deadletter/db';
import {
  INGEST_LIMITS,
  PLAN_LIMITS,
  decideRetry,
  ingestEventSchema,
  planReport,
  redactText,
  redactValue,
  type EventResult,
  type IngestEvent,
  type JobStatus,
  type Plan,
} from '@deadletter/shared';
import { DomainError, QuotaExceededError } from '../errors';
import { errorIdentity } from '../fingerprint';
import { canonicalJson, sha256Hex, uuidv7 } from '../ids';
import { consumeDailyJobQuota } from '../quota';
import { notifyJobChange } from '../realtime';
import { addStats, type StatsDelta } from '../analytics/rollup';
import { addOutboxMessages } from '../outbox';
import { ALERT_TOPIC } from '../recovery/dispatch';
import {
  cancelOpenCommands,
  endRun,
  finishRunOperation,
  scheduleAttempt,
  type DispatchTrigger,
} from '../recovery/dispatch';
import { retryConfigFor } from '../recovery/policies';

/** Who is reporting and under which limits. Built once per request from the authenticated API key. */
export interface IngestContext {
  projectId: string;
  plan: Plan;
  /** Project-specific keys to redact in payloads, results and log data, on top of the defaults. */
  redactKeys: readonly string[];
  /** `apikey:<prefix>`; recorded on every job event. */
  actor: string;
  now?: () => Date;
}

const reject = (code: string, message: string, status = 400) => new DomainError(code, status, message);

const byteLength = (v: unknown) => Buffer.byteLength(canonicalJson(v) ?? '', 'utf8');

interface LockedJob {
  id: string;
  status: JobStatus;
  attemptCount: number;
  version: number;
  createdAt: Date;
  firstStartedAt: Date | null;
  queueName: string;
  type: string;
  dispatchedAttempt: number | null;
  dispatchTrigger: DispatchTrigger | null;
  runStartAttempt: number | null;
  runRecoveryOpId: string | null;
}

/**
 * Apply one reported event. Each event runs in its own transaction with the job row locked (`FOR UPDATE`), so
 * concurrent reports for the same job are serialized and a rejected event never affects the others in a batch.
 * Re-sent events (same `id`) are detected and answered as duplicates without changing anything.
 */
export async function ingestEvent(
  db: PrismaClient,
  ctx: IngestContext,
  raw: unknown,
  index = 0,
  /** Batch callers look every event id up in one query first: the event's id, if any, is then known to be new. */
  idKnownNew = false,
): Promise<EventResult> {
  const parsed = ingestEventSchema.safeParse(raw);
  const rawId = (raw as { id?: unknown } | null)?.id;
  const id = typeof rawId === 'string' ? rawId : undefined;
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const path = issue.path.join('.');
    return {
      index,
      id,
      status: 'rejected',
      error: { code: 'VALIDATION_ERROR', message: path ? `${path}: ${issue.message}` : issue.message },
    };
  }
  const event = parsed.data;

  try {
    if (event.id && !idKnownNew) {
      const dup = await findDuplicate(db, ctx.projectId, event.id);
      if (dup) return dup(index);
    }
    const prepared = prepare(event, ctx);
    const out = await db.$transaction((tx) => apply(tx, ctx, event, prepared), { timeout: 15_000, maxWait: 10_000 });
    notifyJobChange(ctx.projectId, out.jobId);
    return { index, id: event.id, status: 'accepted', ...out };
  } catch (err) {
    if (event.id && isUniqueViolation(err, ['clientEventId'])) {
      // The same event was being applied concurrently and won the race.
      const dup = await findDuplicate(db, ctx.projectId, event.id);
      if (dup) return dup(index);
    }
    if (err instanceof DomainError) {
      return { index, id: event.id, status: 'rejected', error: { code: err.code, message: err.message } };
    }
    throw err;
  }
}

export interface BatchResult {
  accepted: number;
  duplicates: number;
  rejected: number;
  results: EventResult[];
}

/** Apply events in order (order matters for events about the same job). */
export async function ingestBatch(db: PrismaClient, ctx: IngestContext, events: unknown[]): Promise<BatchResult> {
  // One query finds every event that was already applied, instead of one lookup per event.
  const ids = [
    ...new Set(
      events.map((e) => (e as { id?: unknown } | null)?.id).filter((id): id is string => typeof id === 'string'),
    ),
  ];
  const applied = new Set(
    ids.length
      ? (
          await db.jobEvent.findMany({
            where: { projectId: ctx.projectId, clientEventId: { in: ids } },
            select: { clientEventId: true },
          })
        ).map((r) => r.clientEventId)
      : [],
  );
  const seen = new Set<string>();
  const results: EventResult[] = [];
  for (const [i, e] of events.entries()) {
    const id = (e as { id?: unknown } | null)?.id;
    // New only if not stored before and not earlier in this batch (repeats are looked up after the first is applied).
    const knownNew = typeof id === 'string' && !applied.has(id) && !seen.has(id);
    if (typeof id === 'string') seen.add(id);
    results.push(await ingestEvent(db, ctx, e, i, knownNew));
  }
  return {
    accepted: results.filter((r) => r.status === 'accepted').length,
    duplicates: results.filter((r) => r.status === 'duplicate').length,
    rejected: results.filter((r) => r.status === 'rejected').length,
    results,
  };
}

async function findDuplicate(db: Db, projectId: string, clientEventId: string) {
  const row = await db.jobEvent.findUnique({
    where: { projectId_clientEventId: { projectId, clientEventId } },
    select: { jobId: true, job: { select: { status: true } } },
  });
  return row
    ? (index: number): EventResult => ({
        index,
        id: clientEventId,
        status: 'duplicate',
        jobId: row.jobId,
        jobStatus: row.job.status,
      })
    : null;
}

interface Prepared {
  at: Date;
  payload?: { data: Prisma.InputJsonValue; sizeBytes: number; sha256: string };
  metadata?: Prisma.InputJsonValue;
  result?: Prisma.InputJsonValue;
  logData?: Prisma.InputJsonValue;
}

/** Validate sizes and timestamps and redact client data before any database work. */
function prepare(event: IngestEvent, ctx: IngestContext): Prepared {
  const now = (ctx.now ?? (() => new Date()))();
  const at = event.timestamp ? new Date(event.timestamp) : now;
  if (at.getTime() > now.getTime() + INGEST_LIMITS.maxClockSkewMs) {
    throw reject('INVALID_TIMESTAMP', 'timestamp is in the future; check the clock of the reporting machine');
  }
  const redact = (v: unknown) => redactValue(v, { extraKeys: ctx.redactKeys }) as Prisma.InputJsonValue;
  const out: Prepared = { at };

  if (event.type === 'job.enqueued') {
    if (event.payload !== undefined) {
      const limit = PLAN_LIMITS[ctx.plan].maxPayloadBytes;
      const size = byteLength(event.payload);
      if (size > limit) {
        throw reject('PAYLOAD_TOO_LARGE', `payload is ${size} bytes; your plan allows ${limit}`, 413);
      }
      const data = redact(event.payload);
      const json = canonicalJson(data);
      out.payload = { data, sizeBytes: Buffer.byteLength(json, 'utf8'), sha256: sha256Hex(json) };
    }
    if (event.metadata !== undefined) {
      if (byteLength(event.metadata) > INGEST_LIMITS.metadataMaxBytes) {
        throw reject('METADATA_TOO_LARGE', `metadata must be at most ${INGEST_LIMITS.metadataMaxBytes} bytes`);
      }
      out.metadata = redact(event.metadata);
    }
  }
  if (event.type === 'job.succeeded' && event.result !== undefined) {
    const size = byteLength(event.result);
    out.result =
      size > INGEST_LIMITS.resultMaxBytes ? { truncated: true, sizeBytes: size } : redact(event.result ?? null);
  }
  if (event.type === 'job.log' && event.data !== undefined) {
    if (byteLength(event.data) > INGEST_LIMITS.metadataMaxBytes) {
      throw reject('LOG_DATA_TOO_LARGE', `log data must be at most ${INGEST_LIMITS.metadataMaxBytes} bytes`);
    }
    out.logData = redact(event.data);
  }
  return out;
}

async function lockJob(tx: Prisma.TransactionClient, projectId: string, externalId: string) {
  const rows = await tx.$queryRaw<LockedJob[]>`
    SELECT j."id", j."status", j."attemptCount", j."version", j."createdAt", j."firstStartedAt",
           q."name" AS "queueName", j."type", j."dispatchedAttempt", j."dispatchTrigger",
           j."runStartAttempt", j."runRecoveryOpId"
    FROM "Job" j JOIN "Queue" q ON q."id" = j."queueId"
    WHERE j."projectId" = ${projectId}::uuid AND j."externalId" = ${externalId}
    FOR UPDATE OF j`;
  return rows[0] ?? null;
}

export async function queueIdFor(
  tx: Prisma.TransactionClient,
  ctx: Pick<IngestContext, 'projectId' | 'plan'>,
  name: string,
): Promise<string> {
  const existing = await tx.queue.findUnique({ where: { projectId_name: { projectId: ctx.projectId, name } } });
  if (existing) return existing.id;
  const limit = PLAN_LIMITS[ctx.plan].queuesPerProject;
  if ((await tx.queue.count({ where: { projectId: ctx.projectId } })) >= limit) {
    throw new QuotaExceededError(`Your plan allows ${limit} queues per project`);
  }
  // ON CONFLICT: another request may be creating the same queue right now.
  await tx.$executeRaw`
    INSERT INTO "Queue" ("id", "projectId", "name", "updatedAt")
    VALUES (${uuidv7()}::uuid, ${ctx.projectId}::uuid, ${name}, now())
    ON CONFLICT ("projectId", "name") DO NOTHING`;
  return (await tx.queue.findUniqueOrThrow({ where: { projectId_name: { projectId: ctx.projectId, name } } })).id;
}

/** Find the job, creating it (and its queue) on first sight. Creating a job consumes the daily quota. */
async function findOrCreateJob(
  tx: Prisma.TransactionClient,
  ctx: IngestContext,
  event: IngestEvent,
  p: Prepared,
): Promise<{ job: LockedJob; created: boolean }> {
  const found = await lockJob(tx, ctx.projectId, event.job.id);
  if (found) return { job: found, created: false };

  const queueId = await queueIdFor(tx, ctx, event.job.queue);
  const enq = event.type === 'job.enqueued' ? event : undefined;
  const inserted = await tx.$executeRaw`
    INSERT INTO "Job" ("id", "projectId", "queueId", "externalId", "name", "type", "status", "mode", "maxAttempts",
                       "priority", "metadata", "nextAttemptAt", "createdAt", "updatedAt")
    VALUES (${uuidv7()}::uuid, ${ctx.projectId}::uuid, ${queueId}::uuid, ${event.job.id}, ${event.job.name},
            ${event.job.type ?? event.job.name}, 'QUEUED', 'REPORTED', ${event.job.maxAttempts ?? 1},
            ${enq?.priority ?? 0}, ${JSON.stringify(p.metadata ?? {})}::jsonb,
            ${enq?.runAt ? new Date(enq.runAt) : null}, ${p.at}, now())
    ON CONFLICT ("projectId", "externalId") DO NOTHING`;
  if (inserted === 1) {
    const quota = await consumeDailyJobQuota(tx, {
      projectId: ctx.projectId,
      amount: 1,
      limit: PLAN_LIMITS[ctx.plan].jobsPerProjectPerDay,
      now: (ctx.now ?? (() => new Date()))(),
    });
    if (!quota.allowed) {
      throw new QuotaExceededError(`Daily job limit reached (${quota.limit} new jobs per project per UTC day)`, {
        limit: quota.limit,
      });
    }
  }
  const job = await lockJob(tx, ctx.projectId, event.job.id);
  if (!job) throw new Error('job vanished after insert'); // impossible inside one transaction
  return { job, created: inserted === 1 };
}

async function apply(
  tx: Prisma.TransactionClient,
  ctx: IngestContext,
  event: IngestEvent,
  p: Prepared,
): Promise<Pick<EventResult, 'jobId' | 'jobStatus' | 'note'>> {
  const { job, created } = await findOrCreateJob(tx, ctx, event, p);
  const at = p.at;
  let status = job.status;
  let note: string | undefined;
  let attemptNumber: number | undefined;
  const update: Prisma.JobUpdateManyMutationInput = {};
  const eventData: Record<string, unknown> = {};
  let message: string;
  /** Duration that was actually measured: reported by the client, or timed from a recorded start. */
  let measuredMs: number | undefined;

  if (event.job.maxAttempts !== undefined) update.maxAttempts = event.job.maxAttempts;

  switch (event.type) {
    case 'job.enqueued': {
      message = 'Enqueued';
      const attached = p.payload ? await attachPayload(tx, job.id, p.payload) : false;
      if (!created) {
        // An earlier event created the job; this one completes it with the payload and enqueue details.
        if (!attached) note = 'Job was already registered';
        if (p.metadata !== undefined) update.metadata = p.metadata;
        if (event.priority !== undefined) update.priority = event.priority;
      }
      break;
    }
    case 'job.cancelled': {
      const out = planReport(job, { kind: 'cancelled' });
      ({ status, note } = out);
      message = event.reason ? `Cancelled: ${event.reason}` : 'Cancelled';
      if (status !== job.status) {
        Object.assign(update, { finishedAt: at, nextAttemptAt: null, ...endRun });
        await cancelOpenCommands(tx, job.id);
        await finishRunOperation(tx, job.runRecoveryOpId, 'CANCELLED');
      }
      break;
    }
    case 'job.log': {
      message = event.message;
      Object.assign(eventData, { level: event.level, ...(p.logData ? { data: p.logData } : {}) });
      break;
    }
    default: {
      attemptNumber = event.attempt;
      const row = await tx.jobAttempt.findUnique({
        where: { jobId_attemptNumber: { jobId: job.id, attemptNumber } },
        select: { status: true, startedAt: true },
      });
      const startedKnown = row !== null;
      // An attempt DeadLetter dispatched is owned by DeadLetter: the project's retry policy decides what follows a
      // failure, whatever the executor says. Attempts the customer's runtime started on its own stay its decision.
      const owned = job.dispatchedAttempt === attemptNumber;
      let ev: AttemptEvent = event;
      let retryAt: Date | null = null;
      if (owned && event.type === 'job.failed') {
        const { config, policyName } = await retryConfigFor(tx, ctx.projectId, job);
        const budgetAttempt = attemptNumber - (job.runStartAttempt ?? attemptNumber) + 1;
        const d = decideRetry(budgetAttempt, event.error.type, config, { clientSaysRetryable: event.retryable });
        retryAt = d.retry ? new Date(Date.now() + d.delayMs) : null;
        ev = {
          ...event,
          willRetry: d.retry,
          retryable: d.retry ? undefined : d.outcome === 'FAILED' ? false : undefined,
          nextAttemptAt: retryAt?.toISOString(),
        };
        eventData.retryDecision = { policy: policyName, reason: d.reason, ...(d.retry ? { delayMs: d.delayMs } : {}) };
      }
      const out = planReport(
        job,
        ev.type === 'job.started'
          ? { kind: 'started', attempt: attemptNumber }
          : ev.type === 'job.succeeded'
            ? { kind: 'succeeded', attempt: attemptNumber }
            : { kind: 'failed', attempt: attemptNumber, willRetry: ev.willRetry, retryable: ev.retryable },
        row?.status ?? null,
      );
      ({ status, note } = out);
      const current = !note; // the event is about the job's current attempt and moved it
      if (out.attemptCount > job.attemptCount) {
        update.attemptCount = out.attemptCount;
        // Older attempts that never reported a result were lost (worker crashed, process killed).
        await tx.jobAttempt.updateMany({
          where: { jobId: job.id, status: 'RUNNING', attemptNumber: { lt: attemptNumber } },
          data: { status: 'ABANDONED', finishedAt: at },
        });
      }
      const attemptMeta = owned
        ? { trigger: job.dispatchTrigger ?? 'AUTO_RETRY', recoveryOpId: job.runRecoveryOpId }
        : { trigger: attemptNumber === 1 ? ('INITIAL' as const) : ('AUTO_RETRY' as const), recoveryOpId: null };
      message = await recordAttempt(
        tx,
        ctx,
        ev,
        job,
        at,
        row,
        out.recordAttempt,
        current,
        update,
        eventData,
        attemptMeta,
      );
      if (ev.type !== 'job.started' && (ev.durationMs !== undefined || startedKnown)) {
        measuredMs = typeof eventData.durationMs === 'number' ? eventData.durationMs : undefined;
      }
      if (owned && current && ev.type !== 'job.started') {
        if (retryAt) {
          Object.assign(
            update,
            await scheduleAttempt(tx, {
              jobId: job.id,
              attemptNumber: attemptNumber + 1,
              trigger: 'AUTO_RETRY',
              at: retryAt,
            }),
          );
        } else {
          Object.assign(update, endRun);
          await (ev.type === 'job.failed'
            ? finishRunOperation(tx, job.runRecoveryOpId, 'FAILED', `${ev.error.type}: ${ev.error.message}`)
            : finishRunOperation(tx, job.runRecoveryOpId, 'SUCCEEDED'));
        }
      }
      if (event.type === 'job.succeeded' && out.recordAttempt && p.result !== undefined) {
        await tx.jobPayload.upsert({
          where: { jobId: job.id },
          create: { jobId: job.id, result: p.result },
          update: { result: p.result },
        });
      }
    }
  }

  if (status !== job.status) update.status = status;

  // Analytics rollup, in the same transaction: counted once, only when the event moved the job (not for late or
  // repeated events, which carry a note).
  const delta: StatsDelta = {};
  if (created) delta.created = 1;
  if (!note && event.type === 'job.succeeded') delta.succeeded = 1;
  if (!note && event.type === 'job.failed') {
    delta.failed = 1;
    if (status === 'RETRYING') delta.retried = 1;
    else if (status === 'FAILED' || status === 'DEAD_LETTER') delta.deadLettered = 1;
  }
  if ((delta.succeeded || delta.failed) && measuredMs !== undefined) delta.durationMs = measuredMs;
  await addStats(tx, { projectId: ctx.projectId, at, queueName: job.queueName, jobType: job.type }, delta);

  // Alert rules react to jobs that end in failure; the worker evaluates them (never inside this transaction's work).
  if (status !== job.status && (status === 'FAILED' || status === 'DEAD_LETTER')) {
    await addOutboxMessages(tx, [
      {
        topic: ALERT_TOPIC,
        payload: { kind: 'job.failed', projectId: ctx.projectId, jobId: job.id, status },
        dedupeKey: `alert.${job.id}.${status}.${attemptNumber ?? 0}`,
      },
    ]);
  }
  if (Object.keys(update).length > 0) {
    // Compare-and-swap on version as well as the row lock: a write that bypassed the lock would be caught here.
    const r = await tx.job.updateMany({
      where: { id: job.id, version: job.version },
      data: { ...update, version: { increment: 1 } },
    });
    if (r.count !== 1) throw new DomainError('CONCURRENT_UPDATE', 409, 'Job changed while applying the event');
  }

  if (note) eventData.note = note;
  await tx.jobEvent.create({
    data: {
      jobId: job.id,
      projectId: ctx.projectId,
      type: event.type,
      message: message.slice(0, 500),
      data: Object.keys(eventData).length ? (eventData as Prisma.InputJsonValue) : undefined,
      attemptNumber,
      actor: ctx.actor,
      clientEventId: event.id,
      createdAt: at,
    },
  });
  return { jobId: job.id, jobStatus: status, ...(note ? { note } : {}) };
}

/** Store the payload (true if it was new), or detect that this external id was already used for a different payload. */
async function attachPayload(
  tx: Prisma.TransactionClient,
  jobId: string,
  payload: NonNullable<Prepared['payload']>,
): Promise<boolean> {
  const existing = await tx.jobPayload.findUnique({ where: { jobId }, select: { sha256: true } });
  if (existing?.sha256 && existing.sha256 !== payload.sha256) {
    throw reject(
      'JOB_ID_CONFLICT',
      'A job with this id was already reported with a different payload; use a unique id per job',
      409,
    );
  }
  if (existing?.sha256) return false; // same payload reported again
  await tx.jobPayload.upsert({ where: { jobId }, create: { jobId, ...payload }, update: payload });
  return true;
}

type AttemptEvent = Extract<IngestEvent, { type: 'job.started' | 'job.succeeded' | 'job.failed' }>;

/** Write the attempt row and the job columns that describe the current attempt. Returns the timeline message. */
async function recordAttempt(
  tx: Prisma.TransactionClient,
  ctx: IngestContext,
  event: AttemptEvent,
  job: LockedJob,
  at: Date,
  row: { status: string; startedAt: Date } | null,
  write: boolean,
  current: boolean,
  update: Prisma.JobUpdateManyMutationInput,
  eventData: Record<string, unknown>,
  meta: { trigger: DispatchTrigger; recoveryOpId: string | null },
): Promise<string> {
  const n = event.attempt;
  const { trigger, recoveryOpId } = meta;
  const key = { jobId_attemptNumber: { jobId: job.id, attemptNumber: n } };

  if (event.type === 'job.started') {
    if (write && !row) {
      await tx.jobAttempt.create({
        data: { jobId: job.id, attemptNumber: n, trigger, recoveryOpId, startedAt: at, workerId: event.workerId },
      });
    }
    if (current) {
      Object.assign(update, { lastStartedAt: at, nextAttemptAt: null, finishedAt: null });
      if (!job.firstStartedAt) {
        Object.assign(update, { firstStartedAt: at, waitMs: clampInt(at.getTime() - job.createdAt.getTime()) });
      }
    }
    if (event.workerId) eventData.workerId = event.workerId;
    return `Attempt ${n} started`;
  }

  const startedAt = row?.startedAt ?? new Date(at.getTime() - (event.durationMs ?? 0));
  const durationMs = event.durationMs ?? clampInt(at.getTime() - startedAt.getTime());
  if (durationMs !== undefined) eventData.durationMs = durationMs;

  if (event.type === 'job.succeeded') {
    if (write) {
      const data = { status: 'SUCCEEDED' as const, finishedAt: at, durationMs };
      await tx.jobAttempt.upsert({
        where: key,
        create: { jobId: job.id, attemptNumber: n, trigger, recoveryOpId, startedAt, ...data },
        update: data,
      });
    }
    if (current) {
      Object.assign(update, { finishedAt: at, lastDurationMs: durationMs, nextAttemptAt: null });
      if (!job.firstStartedAt) Object.assign(update, { firstStartedAt: startedAt, lastStartedAt: startedAt });
    }
    return `Attempt ${n} succeeded${durationMs !== undefined ? ` in ${durationMs} ms` : ''}`;
  }

  // job.failed
  const errorMessage = redactText(event.error.message);
  const stack = event.error.stack ? redactText(event.error.stack) : null;
  const errorType = event.error.type;
  let errorGroupId: string | null = null;
  if (write) {
    errorGroupId = await upsertErrorGroup(tx, ctx.projectId, {
      errorType,
      message: errorMessage,
      stack,
      jobType: job.type,
      queueName: job.queueName,
      at,
    });
    const nextAt = event.nextAttemptAt ? new Date(event.nextAttemptAt) : null;
    const data = {
      status: 'FAILED' as const,
      finishedAt: at,
      durationMs,
      errorType,
      errorMessage,
      stack,
      errorGroupId,
      retryDelayMs: nextAt ? clampInt(nextAt.getTime() - at.getTime()) : null,
    };
    await tx.jobAttempt.upsert({
      where: key,
      create: { jobId: job.id, attemptNumber: n, trigger, recoveryOpId, startedAt, ...data },
      update: data,
    });
  }
  if (current) {
    const final = !event.willRetry;
    Object.assign(update, {
      lastErrorType: errorType,
      lastErrorMessage: errorMessage,
      lastDurationMs: durationMs,
      errorGroupId,
      nextAttemptAt: event.willRetry && event.nextAttemptAt ? new Date(event.nextAttemptAt) : null,
      finishedAt: final ? at : null,
    });
    if (!job.firstStartedAt) Object.assign(update, { firstStartedAt: startedAt, lastStartedAt: startedAt });
  }
  Object.assign(eventData, { errorType, willRetry: event.willRetry });
  return `Attempt ${n} failed: ${errorType}${errorMessage ? `: ${errorMessage}` : ''}`;
}

async function upsertErrorGroup(
  tx: Prisma.TransactionClient,
  projectId: string,
  e: { errorType: string; message: string; stack: string | null; jobType: string; queueName: string; at: Date },
): Promise<string> {
  const g = errorIdentity(e);
  const rows = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO "ErrorGroup" ("id", "projectId", "fingerprint", "title", "errorType", "normalizedMessage",
                              "stackSignature", "jobType", "queueName", "sampleMessage", "sampleStack",
                              "occurrences", "firstSeenAt", "lastSeenAt")
    VALUES (${uuidv7()}::uuid, ${projectId}::uuid, ${g.fingerprint}, ${g.title}, ${e.errorType}, ${g.normalizedMessage},
            ${g.stackSignature}, ${e.jobType}, ${e.queueName}, ${e.message.slice(0, 2000)}, ${e.stack}, 1, ${e.at}, ${e.at})
    ON CONFLICT ("projectId", "fingerprint") DO UPDATE
      SET "occurrences" = "ErrorGroup"."occurrences" + 1,
          "lastSeenAt" = GREATEST("ErrorGroup"."lastSeenAt", EXCLUDED."lastSeenAt")
    RETURNING "id"`;
  return rows[0]!.id;
}

const clampInt = (n: number) => Math.max(0, Math.min(Math.round(n), 2_147_483_647));

/**
 * Apply an already-validated event inside the caller's transaction. The worker uses this to claim an attempt and
 * record its start atomically with its own checks.
 */
export async function applyEventInTx(tx: Prisma.TransactionClient, ctx: IngestContext, event: IngestEvent) {
  return apply(tx, ctx, event, prepare(event, ctx));
}
