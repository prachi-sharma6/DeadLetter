import type { PrismaClient } from '@deadletter/db';
import { ingestEventSchema } from '@deadletter/shared';
import { applyEventInTx, ingestEvent } from '../ingest/report';
import { notifyJobChange } from '../realtime';
import { createCommand, failAttempt, systemIngestContext } from './commands';
import { decryptSecret, signWebhook } from './crypto';
import type { AttemptMessage } from './dispatch';
import { deliverWebhook } from './webhook';

/** Holds per-queue execution slots (in Redis), so a queue never runs more push attempts at once than allowed. */
export interface ConcurrencyLimiter {
  acquire(queueId: string, limit: number, holder: string, ttlMs: number): Promise<boolean>;
  release(queueId: string, holder: string): Promise<void>;
}

export interface ExecutorDeps {
  db: PrismaClient;
  workerId: string;
  /** Decrypts webhook secrets; push mode fails cleanly without it. */
  encryptionKey?: Buffer;
  webhookTimeoutMs: number;
  /** Development and tests only. */
  allowPrivateNetworks?: boolean;
  isWorkerAlive: (workerId: string) => Promise<boolean>;
  limiter?: ConcurrencyLimiter;
}

export type DispatchOutcome =
  | { outcome: 'executed'; ok: boolean }
  | { outcome: 'command-created' }
  | { outcome: 'skipped'; reason: string }
  | { outcome: 'postponed'; delayMs: number; reason: string }
  | { outcome: 'recovered' };

/** A push attempt that has been RUNNING longer than this (webhook timeout + margin) on a dead worker is lost. */
export const lostAfterMs = (webhookTimeoutMs: number) => webhookTimeoutMs + 60_000;

/**
 * Run one DeadLetter-owned attempt (from the `attempt.dispatch` queue message). Safe to call more than once for the
 * same attempt: duplicates, stale messages (the job moved on) and concurrent workers are detected under the job row
 * lock, so an attempt is executed at most once per dispatch.
 */
export async function runDispatchedAttempt(deps: ExecutorDeps, msg: AttemptMessage): Promise<DispatchOutcome> {
  const { db } = deps;
  const n = msg.attemptNumber;
  const job = await db.job.findUnique({
    where: { id: msg.jobId },
    include: {
      queue: true,
      project: true,
      attempts: { where: { attemptNumber: n } },
      commands: { where: { attemptNumber: n }, select: { id: true } },
    },
  });
  if (!job) return { outcome: 'skipped', reason: 'job deleted' };
  if (job.dispatchedAttempt !== n) return { outcome: 'skipped', reason: 'stale: the job moved on' };
  const attempt = job.attempts[0];

  if (job.project.recoveryMode === 'PULL') {
    if (job.commands.length) return { outcome: 'skipped', reason: 'command already created' };
    if (job.status !== 'QUEUED' && job.status !== 'RETRYING') return { outcome: 'skipped', reason: job.status };
    if (job.queue.paused) return { outcome: 'postponed', delayMs: 5_000, reason: 'queue paused' };
    if (await createCommand(db, { projectId: job.projectId, jobId: job.id, attemptNumber: n })) {
      notifyJobChange(job.projectId, job.id); // dashboards show that the attempt now waits for an agent
      await db.jobEvent.create({
        data: {
          jobId: job.id,
          projectId: job.projectId,
          type: 'dispatch.pull',
          message: `Attempt ${n} is waiting for your agent`,
          attemptNumber: n,
          actor: `worker:${deps.workerId}`,
        },
      });
    }
    return { outcome: 'command-created' };
  }

  // Push mode.
  if (job.status === 'PROCESSING') {
    if (attempt?.status !== 'RUNNING') return { outcome: 'skipped', reason: 'attempt already finished' };
    const stale = Date.now() - attempt.startedAt.getTime() > lostAfterMs(deps.webhookTimeoutMs);
    const alive = attempt.workerId ? await deps.isWorkerAlive(attempt.workerId) : false;
    if (alive && !stale) return { outcome: 'skipped', reason: 'running on another worker' };
    // The worker that started it died mid-delivery (crash, deploy, Redis flush). Count it as a failed attempt.
    await failAttempt(
      db,
      job,
      n,
      { type: 'WorkerLost', message: 'The worker delivering this attempt stopped before it finished' },
      { eventId: `dl.${job.id}.${n}.lost` },
    );
    return { outcome: 'recovered' };
  }
  if (job.status !== 'QUEUED' && job.status !== 'RETRYING') return { outcome: 'skipped', reason: job.status };
  if (job.queue.paused) return { outcome: 'postponed', delayMs: 5_000, reason: 'queue paused' };

  const holder = `${job.id}:${n}`;
  if (deps.limiter) {
    const got = await deps.limiter.acquire(
      job.queue.id,
      job.queue.concurrency,
      holder,
      lostAfterMs(deps.webhookTimeoutMs),
    );
    if (!got) return { outcome: 'postponed', delayMs: 1_000, reason: 'queue at its concurrency limit' };
  }
  try {
    const ctx = await systemIngestContext(db, job.projectId, `worker:${deps.workerId}`);
    const ref = { id: job.externalId, queue: job.queue.name, name: job.name, type: job.type };

    // Claim: re-check under the row lock and record the start in the same transaction.
    const claimed = await db.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ status: string; dispatchedAttempt: number | null }[]>`
        SELECT "status", "dispatchedAttempt" FROM "Job" WHERE "id" = ${job.id}::uuid FOR UPDATE`;
      const row = rows[0];
      if (!row || row.dispatchedAttempt !== n || (row.status !== 'QUEUED' && row.status !== 'RETRYING')) return false;
      await applyEventInTx(
        tx,
        ctx,
        ingestEventSchema.parse({
          id: `dl.${job.id}.${n}.started`,
          type: 'job.started',
          job: ref,
          attempt: n,
          workerId: deps.workerId,
        }),
      );
      return true;
    });
    if (!claimed) return { outcome: 'skipped', reason: 'claimed by another worker' };

    const report = (event: Record<string, unknown>) => ingestEvent(db, ctx, { job: ref, attempt: n, ...event });
    if (!job.project.webhookUrl || !job.project.webhookSecretEnc || !deps.encryptionKey) {
      await report({
        id: `dl.${job.id}.${n}.failed`,
        type: 'job.failed',
        retryable: false,
        error: {
          type: 'WebhookNotConfigured',
          message: deps.encryptionKey
            ? 'The project has no webhook URL or secret'
            : 'APP_ENCRYPTION_KEY is not set on the server, so webhook secrets cannot be used',
        },
      });
      return { outcome: 'executed', ok: false };
    }

    const payload = await db.jobPayload.findUnique({ where: { jobId: job.id }, select: { data: true } });
    const timestamp = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({
      type: 'job.run',
      deliveryId: holder,
      attempt: n,
      trigger: job.dispatchTrigger,
      job: { id: job.id, externalId: job.externalId, queue: job.queue.name, name: job.name, type: job.type },
      payload: payload?.data ?? null,
      metadata: job.metadata,
    });
    const secret = decryptSecret(job.project.webhookSecretEnc, deps.encryptionKey, job.projectId);
    const outcome = await deliverWebhook({
      url: job.project.webhookUrl,
      body,
      timeoutMs: deps.webhookTimeoutMs,
      allowPrivateNetworks: deps.allowPrivateNetworks,
      headers: {
        'content-type': 'application/json',
        'user-agent': 'DeadLetter-Webhook/1.0',
        'x-deadletter-delivery': holder,
        'x-deadletter-timestamp': String(timestamp),
        'x-deadletter-signature': signWebhook(secret, timestamp, body),
        'idempotency-key': holder,
      },
    });
    if (outcome.ok) {
      let result: unknown;
      try {
        result = outcome.body ? JSON.parse(outcome.body) : undefined;
      } catch {
        result = undefined; // a plain-text 2xx is still a success
      }
      await report({
        id: `dl.${job.id}.${n}.succeeded`,
        type: 'job.succeeded',
        durationMs: outcome.durationMs,
        ...(result !== undefined ? { result } : {}),
      });
    } else {
      await report({
        id: `dl.${job.id}.${n}.failed`,
        type: 'job.failed',
        durationMs: outcome.durationMs,
        error: { type: outcome.errorType, message: outcome.message },
        ...(outcome.retryable ? {} : { retryable: false }),
      });
    }
    return { outcome: 'executed', ok: outcome.ok };
  } finally {
    await deps.limiter?.release(job.queue.id, holder);
  }
}
