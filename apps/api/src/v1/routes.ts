import { z } from 'zod';
import {
  DomainError,
  currentDailyJobUsage,
  getJobByExternalId,
  ingestBatch,
  ingestEvent,
  utcDay,
} from '@deadletter/core';
import {
  PLAN_LIMITS,
  batchEnvelopeSchema,
  batchRequestSchema,
  batchResponseSchema,
  eventResponseSchema,
  ingestEventSchema,
  jobViewSchema,
  projectInfoSchema,
} from '@deadletter/shared';
import type { IngestContext } from '@deadletter/core';
import { parse } from '../http/registry';
import { v1RecoveryRoutes } from './recovery-routes';
import { v1Route, type V1Context, type V1RouteDef } from './registry';

const ingestContext = (ctx: V1Context): IngestContext => ({
  projectId: ctx.project.id,
  plan: ctx.org.plan,
  redactKeys: ctx.project.redactKeys,
  actor: ctx.actor,
});

/** HTTP status for an event rejected by the single-event endpoint (the batch endpoint reports per event instead). */
const REJECTION_STATUS: Record<string, number> = {
  PAYLOAD_TOO_LARGE: 413,
  JOB_ID_CONFLICT: 409,
  QUOTA_EXCEEDED: 429,
  CONCURRENT_UPDATE: 409,
};

const v1IngestRoutes: V1RouteDef[] = [
  v1Route({
    method: 'get',
    path: '/project',
    scope: null,
    tag: 'Project',
    summary: 'Check an API key',
    description: 'Returns the project the key belongs to, its permissions and today’s usage. Use it to verify setup.',
    response: projectInfoSchema,
    handler: async (_req, ctx, deps) => ({
      project: { id: ctx.project.id, name: ctx.project.name, slug: ctx.project.slug },
      key: { prefix: ctx.key.prefix, scopes: ctx.key.scopes },
      limits: {
        jobsPerDay: PLAN_LIMITS[ctx.org.plan].jobsPerProjectPerDay,
        maxPayloadBytes: PLAN_LIMITS[ctx.org.plan].maxPayloadBytes,
        jobsToday: await currentDailyJobUsage(deps.db, ctx.project.id, utcDay(new Date())),
      },
    }),
  }),
  v1Route({
    method: 'post',
    path: '/events',
    scope: 'jobs:write',
    ingest: true,
    tag: 'Events',
    summary: 'Report one job event',
    description:
      'Report that a job was enqueued, started, succeeded, failed, was cancelled, or log a line to its timeline. ' +
      'The job is created on its first event. Events may arrive late or twice: send an `id` and repeats are ignored.',
    body: ingestEventSchema,
    response: eventResponseSchema,
    idempotent: true,
    errors: { 409: 'JOB_ID_CONFLICT', 413: 'PAYLOAD_TOO_LARGE', 429: 'QUOTA_EXCEEDED or RATE_LIMITED' },
    handler: async (req, ctx, deps) => {
      parse(ingestEventSchema, req.body); // a single invalid event is a 400 with field details
      const result = await ingestEvent(deps.db, ingestContext(ctx), req.body);
      if (result.status === 'rejected' && result.error) {
        throw new DomainError(result.error.code, REJECTION_STATUS[result.error.code] ?? 400, result.error.message);
      }
      return result;
    },
  }),
  v1Route({
    method: 'post',
    path: '/events/batch',
    scope: 'jobs:write',
    ingest: true,
    tag: 'Events',
    summary: 'Report up to 100 job events',
    description:
      'Events are applied in order, each on its own: an invalid or rejected event does not affect the others. ' +
      'The response lists the outcome of every event. This is what the SDK uses.',
    body: batchRequestSchema,
    response: batchResponseSchema,
    idempotent: true,
    handler: async (req, ctx, deps) => {
      const { events } = parse(batchEnvelopeSchema, req.body);
      return ingestBatch(deps.db, ingestContext(ctx), events);
    },
  }),
  v1Route({
    method: 'get',
    path: '/jobs/:externalId',
    scope: 'jobs:read',
    tag: 'Jobs',
    summary: 'Get a job by your id',
    description: 'Status, attempts and last error of a job, looked up by the id you reported it with (URL-encoded).',
    params: { externalId: 'Your id for the job (the `job.id` you reported).' },
    response: z.object({ data: jobViewSchema }),
    errors: { 404: 'NOT_FOUND' },
    handler: (req, ctx, deps) => getJobByExternalId(deps.db, ctx.project.id, String(req.params.externalId)),
  }),
];

export const v1Routes: V1RouteDef[] = [...v1IngestRoutes, ...v1RecoveryRoutes];
