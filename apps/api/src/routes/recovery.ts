import type { Request } from 'express';
import {
  cancelBulkOperation,
  cancelJob,
  cancelPendingRetry,
  createBulkOperation,
  createPolicy,
  deletePolicy,
  getBulkOperation,
  getJobDetail,
  listJobs,
  listPolicies,
  listQueues,
  parseEncryptionKey,
  policyRevisions,
  publicRecoverySettings,
  replayJob,
  retryJob,
  rotateWebhookSecret,
  updatePolicy,
  updateQueue,
  updateRecoverySettings,
  type RecoveryScope,
} from '@deadletter/core';
import {
  bulkOperationSchema,
  cancelJobSchema,
  jobListQuerySchema,
  recoverySettingsSchema,
  replayJobSchema,
  retryJobSchema,
  retryPolicySchema,
  updateQueueSchema,
  updateRetryPolicySchema,
} from '@deadletter/shared';
import { z } from 'zod';
import { connectedAgents } from '../http/agents';
import { requireAuth, requireProject, type AppDeps } from '../http/context';
import { ok, parse, route } from '../http/registry';

const scopeOf = (req: Request): RecoveryScope => {
  const access = requireProject(req);
  return { project: access.project, org: { id: access.org.id, plan: access.org.plan } };
};

/** The idempotency key may come in the body or, like the public API, as an Idempotency-Key header. */
const idemKey = (req: Request, body: { idempotencyKey?: string }) =>
  body.idempotencyKey ?? req.get('idempotency-key') ?? undefined;

let cachedKey: { raw: string; key: Buffer } | undefined;
export function encryptionKey(deps: AppDeps): Buffer | undefined {
  const raw = deps.config.APP_ENCRYPTION_KEY;
  if (!raw) return undefined;
  if (cachedKey?.raw !== raw) cachedKey = { raw, key: parseEncryptionKey(raw) };
  return cachedKey.key;
}

const policyUpdateSchema = updateRetryPolicySchema.extend({ expectedVersion: z.number().int().min(1).optional() });

export const recoveryRoutes = [
  // ── jobs ──
  route({
    method: 'get',
    path: '/projects/:projectId/jobs',
    scope: 'project',
    role: 'VIEWER',
    summary: 'List jobs (filter by status, queue, type, error group; search by id or name)',
    handler: (req, _res, deps) =>
      listJobs(deps.db, requireProject(req).project.id, parse(jobListQuerySchema, req.query)),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/jobs/:jobId',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Job detail: attempts, timeline, payload (redacted), recovery history',
    handler: (req, _res, deps) => getJobDetail(deps.db, requireProject(req).project.id, String(req.params.jobId)),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/jobs/:jobId/retry',
    scope: 'project',
    role: 'MEMBER',
    summary: 'Retry a failed or dead-lettered job',
    handler: async (req, res, deps) => {
      const body = parse(retryJobSchema, req.body);
      const r = await retryJob(deps.db, requireAuth(req).actor, scopeOf(req), String(req.params.jobId), {
        ...body,
        idempotencyKey: idemKey(req, body),
      });
      return ok(res, r, r.replayed ? 200 : 202);
    },
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/jobs/:jobId/cancel',
    scope: 'project',
    role: 'MEMBER',
    summary: 'Cancel a job that has not finished',
    handler: (req, _res, deps) =>
      cancelJob(
        deps.db,
        requireAuth(req).actor,
        scopeOf(req),
        String(req.params.jobId),
        parse(cancelJobSchema, req.body),
      ),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/jobs/:jobId/cancel-retry',
    scope: 'project',
    role: 'MEMBER',
    summary: 'Cancel an automatic retry that has not started yet',
    handler: (req, _res, deps) =>
      cancelPendingRetry(deps.db, requireAuth(req).actor, scopeOf(req), String(req.params.jobId)),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/jobs/:jobId/replay',
    scope: 'project',
    role: 'MEMBER',
    summary: 'Run a finished job again as a new job (optionally with a corrected payload)',
    handler: async (req, res, deps) => {
      const body = parse(replayJobSchema, req.body);
      const r = await replayJob(deps.db, requireAuth(req).actor, scopeOf(req), String(req.params.jobId), {
        ...body,
        idempotencyKey: idemKey(req, body),
      });
      return ok(res, r, r.replayed ? 200 : 202);
    },
  }),

  // ── bulk operations ──
  route({
    method: 'post',
    path: '/projects/:projectId/bulk-operations',
    scope: 'project',
    role: 'MEMBER',
    summary: 'Retry or cancel many jobs (by ids or by filter) in the background',
    handler: async (req, res, deps) =>
      ok(
        res,
        await createBulkOperation(deps.db, requireAuth(req).actor, scopeOf(req), parse(bulkOperationSchema, req.body)),
        202,
      ),
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/bulk-operations/:bulkId',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Progress of a bulk operation',
    handler: (req, _res, deps) => getBulkOperation(deps.db, requireProject(req).project.id, String(req.params.bulkId)),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/bulk-operations/:bulkId/cancel',
    scope: 'project',
    role: 'MEMBER',
    summary: 'Stop a running bulk operation (jobs already handled stay handled)',
    handler: (req, _res, deps) =>
      cancelBulkOperation(deps.db, requireProject(req).project.id, String(req.params.bulkId)),
  }),

  // ── retry policies ──
  route({
    method: 'get',
    path: '/projects/:projectId/retry-policies',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Retry policies, in precedence order',
    handler: (req, _res, deps) => listPolicies(deps.db, requireProject(req).project.id),
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/retry-policies',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Create a retry policy',
    handler: async (req, res, deps) =>
      ok(
        res,
        await createPolicy(deps.db, requireAuth(req).actor, requireProject(req), parse(retryPolicySchema, req.body)),
        201,
      ),
  }),
  route({
    method: 'patch',
    path: '/projects/:projectId/retry-policies/:policyId',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Change a retry policy (send expectedVersion to detect concurrent edits)',
    handler: (req, _res, deps) => {
      const { expectedVersion, ...input } = parse(policyUpdateSchema, req.body);
      return updatePolicy(
        deps.db,
        requireAuth(req).actor,
        requireProject(req),
        String(req.params.policyId),
        input,
        expectedVersion,
      );
    },
  }),
  route({
    method: 'delete',
    path: '/projects/:projectId/retry-policies/:policyId',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Delete a retry policy',
    handler: async (req, _res, deps) => {
      await deletePolicy(deps.db, requireAuth(req).actor, requireProject(req), String(req.params.policyId));
      return { deleted: true };
    },
  }),
  route({
    method: 'get',
    path: '/projects/:projectId/retry-policies/:policyId/revisions',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Change history of a retry policy',
    handler: (req, _res, deps) => policyRevisions(deps.db, requireProject(req).project.id, String(req.params.policyId)),
  }),

  // ── queues ──
  route({
    method: 'get',
    path: '/projects/:projectId/queues',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Queues with job counts per status',
    handler: (req, _res, deps) => listQueues(deps.db, requireProject(req).project.id),
  }),
  route({
    method: 'patch',
    path: '/projects/:projectId/queues/:queueId',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Pause or resume a queue, or change its concurrency',
    handler: (req, _res, deps) =>
      updateQueue(
        deps.db,
        requireAuth(req).actor,
        requireProject(req),
        String(req.params.queueId),
        parse(updateQueueSchema, req.body),
      ),
  }),

  // ── how DeadLetter runs retries for this project ──
  route({
    method: 'get',
    path: '/projects/:projectId/recovery',
    scope: 'project',
    role: 'VIEWER',
    summary: 'Recovery mode (pull agent or push webhook), webhook status and connected agents',
    handler: async (req, _res, deps) =>
      publicRecoverySettings(requireProject(req).project, {
        encryptionConfigured: Boolean(encryptionKey(deps)),
        agents: await connectedAgents(deps.redis, requireProject(req).project.id),
      }),
  }),
  route({
    method: 'patch',
    path: '/projects/:projectId/recovery',
    scope: 'project',
    role: 'ADMIN',
    summary: 'Choose pull (agent) or push (webhook) mode and set the webhook URL',
    handler: async (req, _res, deps) => {
      const project = await updateRecoverySettings(
        deps.db,
        requireAuth(req).actor,
        requireProject(req),
        parse(recoverySettingsSchema, req.body),
        { allowPrivateNetworks: deps.config.WEBHOOK_ALLOW_PRIVATE_NETWORKS },
      );
      return publicRecoverySettings(project, {
        encryptionConfigured: Boolean(encryptionKey(deps)),
        agents: await connectedAgents(deps.redis, project.id),
      });
    },
  }),
  route({
    method: 'post',
    path: '/projects/:projectId/recovery/webhook-secret',
    scope: 'project',
    role: 'ADMIN',
    verified: true,
    summary: 'Create or replace the webhook signing secret (shown once)',
    handler: async (req, res, deps) => {
      res.setHeader('cache-control', 'no-store');
      return ok(
        res,
        await rotateWebhookSecret(deps.db, requireAuth(req).actor, requireProject(req), encryptionKey(deps)),
        201,
      );
    },
  }),
];
