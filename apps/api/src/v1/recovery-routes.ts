import { z } from 'zod';
import {
  NotFoundError,
  ackCommand,
  cancelJob,
  leaseCommands,
  replayJob,
  retryJob,
  submitManagedJob,
  type RecoveryScope,
} from '@deadletter/core';
import {
  cancelJobSchema,
  commandAckSchema,
  commandViewSchema,
  commandsQuerySchema,
  replayJobSchema,
  retryJobSchema,
  submitJobSchema,
} from '@deadletter/shared';
import type { Request } from 'express';
import type { AppDeps } from '../http/context';
import { markAgentSeen } from '../http/agents';
import { parse } from '../http/registry';
import { v1Route, type V1Context, type V1RouteDef } from './registry';

const scopeOf = (ctx: V1Context): RecoveryScope => ({ project: ctx.project, org: ctx.org });
const actorOf = (req: Request, ctx: V1Context) => ({ label: ctx.actor, requestId: req.id, ip: req.ip });

async function jobIdFor(deps: AppDeps, ctx: V1Context, externalId: string) {
  const job = await deps.db.job.findUnique({
    where: { projectId_externalId: { projectId: ctx.project.id, externalId } },
    select: { id: true },
  });
  if (!job) throw new NotFoundError('Job');
  return job.id;
}

/** Agents identify themselves; otherwise the key prefix and address tell them apart. */
const agentIdOf = (req: Request, ctx: V1Context, explicit?: string) =>
  explicit ?? `${ctx.key.prefix}@${req.ip ?? 'unknown'}`;

const jobSummary = z.object({
  id: z.uuid(),
  externalId: z.string(),
  status: z.string(),
  attemptCount: z.number().int(),
  nextAttemptAt: z.iso.datetime().nullable(),
});
const operation = z.object({
  id: z.uuid(),
  kind: z.enum(['RETRY', 'REPLAY', 'CANCEL']),
  status: z.string(),
  attemptNumber: z.number().int().nullable(),
  resultJobId: z.uuid().nullable(),
});
const recoveryResponse = z.object({ data: z.object({ operation, job: jobSummary, replayed: z.boolean().optional() }) });
const externalIdParam = { externalId: 'Your id for the job (URL-encoded).' };
const withKey = <T extends { idempotencyKey?: string }>(req: Request, body: T) => ({
  ...body,
  idempotencyKey: body.idempotencyKey ?? req.get('idempotency-key') ?? undefined,
});

/** Recovery, managed jobs and the pull-agent protocol on the public API. */
export const v1RecoveryRoutes: V1RouteDef[] = [
  v1Route({
    method: 'post',
    path: '/jobs',
    scope: 'jobs:write',
    tag: 'Jobs',
    summary: 'Submit a job for DeadLetter to run',
    description:
      'DeadLetter runs the job through your project executor: your webhook (push) or your SDK agent (pull). ' +
      'The retry policy decides retries. Submitting the same id again returns the existing job.',
    body: submitJobSchema,
    response: z.object({ data: z.object({ job: jobSummary, created: z.boolean() }) }),
    status: 202,
    idempotent: true,
    errors: { 409: 'JOB_ID_CONFLICT', 429: 'QUOTA_EXCEEDED or RATE_LIMITED' },
    handler: (req, ctx, deps) =>
      submitManagedJob(deps.db, actorOf(req, ctx), scopeOf(ctx), parse(submitJobSchema, req.body)),
  }),
  v1Route({
    method: 'post',
    path: '/jobs/:externalId/retry',
    scope: 'recover',
    tag: 'Recovery',
    summary: 'Retry a failed or dead-lettered job',
    params: externalIdParam,
    body: retryJobSchema,
    response: recoveryResponse,
    status: 202,
    errors: { 404: 'NOT_FOUND', 409: 'INVALID_STATE (the job is not FAILED or DEAD_LETTER)' },
    handler: async (req, ctx, deps) =>
      retryJob(
        deps.db,
        actorOf(req, ctx),
        scopeOf(ctx),
        await jobIdFor(deps, ctx, String(req.params.externalId)),
        withKey(req, parse(retryJobSchema, req.body)),
      ),
  }),
  v1Route({
    method: 'post',
    path: '/jobs/:externalId/cancel',
    scope: 'recover',
    tag: 'Recovery',
    summary: 'Cancel a job that has not finished',
    params: externalIdParam,
    body: cancelJobSchema,
    response: recoveryResponse,
    errors: { 404: 'NOT_FOUND', 409: 'INVALID_STATE' },
    handler: async (req, ctx, deps) =>
      cancelJob(
        deps.db,
        actorOf(req, ctx),
        scopeOf(ctx),
        await jobIdFor(deps, ctx, String(req.params.externalId)),
        parse(cancelJobSchema, req.body),
      ),
  }),
  v1Route({
    method: 'post',
    path: '/jobs/:externalId/replay',
    scope: 'recover',
    tag: 'Recovery',
    summary: 'Run a finished job again as a new job',
    params: externalIdParam,
    body: replayJobSchema,
    response: recoveryResponse,
    status: 202,
    errors: { 404: 'NOT_FOUND', 409: 'INVALID_STATE or REPLAY_COMPLETED_DISABLED' },
    handler: async (req, ctx, deps) =>
      replayJob(
        deps.db,
        actorOf(req, ctx),
        scopeOf(ctx),
        await jobIdFor(deps, ctx, String(req.params.externalId)),
        withKey(req, parse(replayJobSchema, req.body)),
      ),
  }),
  v1Route({
    method: 'get',
    path: '/commands',
    scope: 'jobs:write',
    tag: 'Agent',
    summary: 'Lease work for your agent (long poll)',
    description:
      'Used by the SDK agent in pull mode. Waits up to `wait` seconds for attempts to run in your process and leases ' +
      'them for 60 seconds. Keep a lease alive with ack status "running"; an expired lease returns the command.',
    response: z.object({ data: z.array(commandViewSchema) }),
    handler: async (req, ctx, deps) => {
      const q = parse(commandsQuerySchema, req.query);
      const agentId = agentIdOf(req, ctx, q.agentId);
      await markAgentSeen(deps.redis, ctx.project.id, agentId).catch(() => undefined);
      const deadline = Date.now() + q.wait * 1_000;
      let closed = false;
      req.on('close', () => {
        closed = true;
      });
      for (;;) {
        const leased = await leaseCommands(deps.db, ctx.project.id, agentId, q.max);
        if (leased.length || closed || Date.now() >= deadline) return leased;
        await new Promise((r) => setTimeout(r, 1_000));
      }
    },
  }),
  v1Route({
    method: 'post',
    path: '/commands/:commandId/ack',
    scope: 'jobs:write',
    tag: 'Agent',
    summary: 'Report progress or completion of a command',
    params: { commandId: 'The command id from GET /commands.' },
    body: commandAckSchema,
    response: z.object({ data: z.object({ status: z.string(), leaseUntil: z.iso.datetime().nullable() }) }),
    errors: { 404: 'NOT_FOUND', 409: 'COMMAND_NOT_LEASED (stop working on it)' },
    handler: (req, ctx, deps) => {
      const q = parse(commandsQuerySchema.pick({ agentId: true }), req.query);
      return ackCommand(
        deps.db,
        ctx.project.id,
        String(req.params.commandId),
        agentIdOf(req, ctx, q.agentId),
        parse(commandAckSchema, req.body),
      );
    },
  }),
];
