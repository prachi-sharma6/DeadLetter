import type { Db, Prisma, PrismaClient } from '@deadletter/db';
import type { CommandView, JobStatus } from '@deadletter/shared';
import { DomainError, NotFoundError } from '../errors';
import { ingestEvent, type IngestContext } from '../ingest/report';
import { notifyJobChange } from '../realtime';

/** How long an agent holds a command before it returns to the queue (extended while the agent reports progress). */
export const COMMAND_LEASE_MS = 60_000;
/** A command no agent has finished by then fails the attempt. */
export const COMMAND_TTL_MS = 24 * 60 * 60_000;
/** Deliveries before a command that keeps losing its agent is given up. */
export const MAX_COMMAND_DELIVERIES = 3;

const RUNNABLE: readonly JobStatus[] = ['QUEUED', 'RETRYING', 'PROCESSING'];

/** Ingest context for events DeadLetter itself records (lost agents, expired commands). */
export async function systemIngestContext(db: Db, projectId: string, actor = 'system'): Promise<IngestContext> {
  const p = await db.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { redactKeys: true, org: { select: { plan: true } } },
  });
  return { projectId, plan: p.org.plan, redactKeys: p.redactKeys, actor };
}

/** Record that a DeadLetter-owned attempt failed without the executor reporting it. The retry policy decides next. */
export async function failAttempt(
  db: PrismaClient,
  job: { id: string; projectId: string },
  attemptNumber: number,
  error: { type: string; message: string },
  opts: { eventId: string; retryable?: boolean; actor?: string },
) {
  const full = await db.job.findUnique({ where: { id: job.id }, include: { queue: { select: { name: true } } } });
  if (!full) return;
  const ctx = await systemIngestContext(db, job.projectId, opts.actor);
  await ingestEvent(db, ctx, {
    id: opts.eventId,
    type: 'job.failed',
    job: { id: full.externalId, queue: full.queue.name, name: full.name, type: full.type },
    attempt: attemptNumber,
    error,
    ...(opts.retryable === false ? { retryable: false } : {}),
  });
}

/** Create the command for a pull-mode attempt (idempotent: one command per attempt). */
export async function createCommand(
  db: Db,
  input: { projectId: string; jobId: string; attemptNumber: number; now?: Date },
): Promise<boolean> {
  const r = await db.agentCommand.createMany({
    data: [
      {
        projectId: input.projectId,
        jobId: input.jobId,
        attemptNumber: input.attemptNumber,
        expiresAt: new Date((input.now ?? new Date()).getTime() + COMMAND_TTL_MS),
      },
    ],
    skipDuplicates: true,
  });
  return r.count === 1;
}

/**
 * Lease up to `max` waiting commands to an agent. `FOR UPDATE SKIP LOCKED` lets many agents poll at once without
 * ever handing the same command to two of them.
 */
export async function leaseCommands(
  db: PrismaClient,
  projectId: string,
  agentId: string,
  max: number,
): Promise<CommandView[]> {
  const leased = await db.$queryRaw<{ id: string; jobId: string; attemptNumber: number; leaseUntil: Date }[]>`
    UPDATE "AgentCommand" SET "status" = 'LEASED', "leaseOwner" = ${agentId},
           "leaseUntil" = now() + make_interval(secs => ${COMMAND_LEASE_MS / 1000}),
           "deliveries" = "deliveries" + 1, "updatedAt" = now()
    WHERE "id" IN (
      SELECT "id" FROM "AgentCommand"
      WHERE "projectId" = ${projectId}::uuid AND "status" = 'PENDING' AND "expiresAt" > now()
      ORDER BY "createdAt" LIMIT ${max}
      FOR UPDATE SKIP LOCKED)
    RETURNING "id", "jobId", "attemptNumber", "leaseUntil"`;
  if (!leased.length) return [];

  const jobs = await db.job.findMany({
    where: { id: { in: leased.map((c) => c.jobId) } },
    include: { queue: { select: { name: true } }, payload: { select: { data: true } } },
  });
  const byId = new Map(jobs.map((j) => [j.id, j]));
  const views: CommandView[] = [];
  for (const c of leased) {
    const job = byId.get(c.jobId);
    // The job moved on (cancelled, retry cancelled, already finished): withdraw instead of running stale work.
    if (!job || job.dispatchedAttempt !== c.attemptNumber || !RUNNABLE.includes(job.status)) {
      await db.agentCommand.update({ where: { id: c.id }, data: { status: 'CANCELLED', leaseUntil: null } });
      continue;
    }
    notifyJobChange(projectId, job.id); // an agent picked it up
    views.push({
      id: c.id,
      attempt: c.attemptNumber,
      trigger: job.dispatchTrigger ?? 'AUTO_RETRY',
      leaseUntil: c.leaseUntil.toISOString(),
      job: {
        id: job.id,
        externalId: job.externalId,
        queue: job.queue.name,
        name: job.name,
        type: job.type,
        maxAttempts: job.maxAttempts,
      },
      payload: job.payload?.data ?? null,
      metadata: (job.metadata ?? {}) as Record<string, unknown>,
      eventIdPrefix: `cmd.${c.id}`,
    });
  }
  return views;
}

export interface CommandAck {
  status: 'running' | 'done' | 'failed';
  error?: { type: string; message: string };
  permanent?: boolean;
}

/**
 * An agent reports progress or completion. `running` extends the lease; `done` means the agent reported the attempt's
 * result (or handed the job to its own queue, `handedOff`); `failed` means it could not run the job at all.
 */
export async function ackCommand(
  db: PrismaClient,
  projectId: string,
  commandId: string,
  agentId: string,
  ack: CommandAck & { handedOff?: boolean },
) {
  const cmd = await db.agentCommand.findFirst({ where: { id: commandId, projectId } });
  if (!cmd) throw new NotFoundError('Command');
  if (cmd.status !== 'LEASED' || cmd.leaseOwner !== agentId) {
    throw new DomainError(
      'COMMAND_NOT_LEASED',
      409,
      'This command is no longer leased to this agent (lease expired or the job was cancelled); stop working on it.',
    );
  }
  if (ack.status === 'running') {
    const leaseUntil = new Date(Date.now() + COMMAND_LEASE_MS);
    await db.agentCommand.update({ where: { id: commandId }, data: { leaseUntil } });
    return { status: 'LEASED' as const, leaseUntil };
  }
  const data: Prisma.AgentCommandUpdateInput =
    ack.status === 'done'
      ? { status: 'DONE', leaseUntil: null }
      : {
          status: 'FAILED',
          leaseUntil: null,
          error: `${ack.error?.type ?? 'AgentError'}: ${ack.error?.message ?? ''}`,
        };
  await db.agentCommand.update({ where: { id: commandId }, data });
  if (ack.status === 'failed') {
    await failAttempt(
      db,
      { id: cmd.jobId, projectId },
      cmd.attemptNumber,
      { type: ack.error?.type ?? 'AgentError', message: ack.error?.message ?? 'The agent could not run the job' },
      { eventId: `cmd.${cmd.id}.failed`, retryable: ack.permanent ? false : undefined, actor: `agent:${agentId}` },
    );
  } else if (!ack.handedOff) {
    const attempt = await db.jobAttempt.findUnique({
      where: { jobId_attemptNumber: { jobId: cmd.jobId, attemptNumber: cmd.attemptNumber } },
      select: { status: true },
    });
    if (!attempt || attempt.status === 'RUNNING') {
      await failAttempt(
        db,
        { id: cmd.jobId, projectId },
        cmd.attemptNumber,
        { type: 'AgentNoResult', message: 'The agent finished the command without reporting a result' },
        { eventId: `cmd.${cmd.id}.noresult`, actor: `agent:${agentId}` },
      );
    }
  }
  return { status: data.status as string, leaseUntil: null };
}

/**
 * Maintenance: return commands whose agent vanished to the queue (up to MAX_COMMAND_DELIVERIES deliveries), and fail
 * attempts whose command nobody finished in time. Runs on the leader worker.
 */
export async function expireCommands(db: PrismaClient, now = new Date()) {
  const requeued = await db.agentCommand.updateMany({
    where: { status: 'LEASED', leaseUntil: { lt: now }, deliveries: { lt: MAX_COMMAND_DELIVERIES } },
    data: { status: 'PENDING', leaseOwner: null, leaseUntil: null },
  });

  const lost = await db.agentCommand.findMany({
    where: {
      OR: [
        { status: 'LEASED', leaseUntil: { lt: now }, deliveries: { gte: MAX_COMMAND_DELIVERIES } },
        { status: 'PENDING', expiresAt: { lt: now } },
        // Handed off to the customer's own queue but no result ever arrived.
        { status: 'DONE', expiresAt: { lt: now }, job: { dispatchedAttempt: { not: null } } },
      ],
    },
    take: 200,
  });
  for (const c of lost) {
    const claimed = await db.agentCommand.updateMany({
      where: { id: c.id, status: c.status },
      data: { status: 'EXPIRED', leaseUntil: null },
    });
    if (claimed.count !== 1) continue; // another leader tick got it
    const neverPicked = c.status === 'PENDING';
    const job = await db.job.findUnique({ where: { id: c.jobId }, select: { dispatchedAttempt: true } });
    if (job?.dispatchedAttempt !== c.attemptNumber) continue; // the job moved on
    await failAttempt(
      db,
      { id: c.jobId, projectId: c.projectId },
      c.attemptNumber,
      neverPicked
        ? { type: 'NoAgent', message: 'No agent picked up this job within 24 hours. Is the DeadLetter agent running?' }
        : c.status === 'DONE'
          ? { type: 'NoResult', message: 'The job was handed to your queue but no result was reported' }
          : { type: 'AgentLost', message: `The agent stopped responding ${MAX_COMMAND_DELIVERIES} times` },
      { eventId: `cmd.${c.id}.expired`, retryable: neverPicked ? false : undefined },
    );
  }
  return { requeued: requeued.count, expired: lost.length };
}
