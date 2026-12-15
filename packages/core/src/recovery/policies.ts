import type { Db, Prisma, PrismaClient, RetryPolicy } from '@deadletter/db';
import {
  DEFAULT_RETRY_CONFIG,
  resolvePolicy,
  type RetryConfig,
  type RetryPolicyInput,
  type updateRetryPolicySchema,
} from '@deadletter/shared';
import type { z } from 'zod';
import { writeAudit, type Actor } from '../audit';
import { BadRequestError, ConcurrentUpdateError, NotFoundError, QuotaExceededError } from '../errors';
import type { ProjectAccess } from '../identity/orgs';

export const MAX_POLICIES_PER_PROJECT = 50;

const snapshot = (p: RetryPolicy) => ({
  name: p.name,
  queueName: p.queueName,
  jobType: p.jobType,
  maxAttempts: p.maxAttempts,
  initialDelayMs: p.initialDelayMs,
  maxDelayMs: p.maxDelayMs,
  backoff: p.backoff,
  jitter: p.jitter,
  retryableErrors: p.retryableErrors,
  nonRetryableErrors: p.nonRetryableErrors,
  priority: p.priority,
  enabled: p.enabled,
});

export const publicPolicy = (p: RetryPolicy) => ({
  id: p.id,
  ...snapshot(p),
  version: p.version,
  createdAt: p.createdAt,
  updatedAt: p.updatedAt,
});

export async function listPolicies(db: Db, projectId: string) {
  const rows = await db.retryPolicy.findMany({
    where: { projectId },
    orderBy: [{ priority: 'desc' }, { createdAt: 'asc' }],
  });
  return rows.map(publicPolicy);
}

export async function createPolicy(db: PrismaClient, actor: Actor, access: ProjectAccess, input: RetryPolicyInput) {
  return db.$transaction(async (tx) => {
    if ((await tx.retryPolicy.count({ where: { projectId: access.project.id } })) >= MAX_POLICIES_PER_PROJECT) {
      throw new QuotaExceededError(`A project can have at most ${MAX_POLICIES_PER_PROJECT} retry policies`);
    }
    const p = await tx.retryPolicy.create({ data: { ...input, projectId: access.project.id } });
    await tx.retryPolicyRevision.create({
      data: { policyId: p.id, version: 1, action: 'created', snapshot: snapshot(p), actor: actor.label },
    });
    await audit(tx, actor, access, 'retry_policy.created', p);
    return publicPolicy(p);
  });
}

/**
 * Update a policy. `expectedVersion` (from the client's copy) makes concurrent edits fail loudly instead of one
 * silently overwriting the other. Every change writes an immutable revision.
 */
export async function updatePolicy(
  db: PrismaClient,
  actor: Actor,
  access: ProjectAccess,
  policyId: string,
  input: z.output<typeof updateRetryPolicySchema>,
  expectedVersion?: number,
) {
  return db.$transaction(async (tx) => {
    const current = await tx.retryPolicy.findFirst({ where: { id: policyId, projectId: access.project.id } });
    if (!current) throw new NotFoundError('Retry policy');
    if (expectedVersion !== undefined && expectedVersion !== current.version) throw new ConcurrentUpdateError('Policy');
    const merged = { ...snapshot(current), ...input };
    if (merged.maxDelayMs < merged.initialDelayMs) {
      throw new BadRequestError('VALIDATION_ERROR', 'maxDelayMs: Must be ≥ initialDelayMs');
    }
    const r = await tx.retryPolicy.updateMany({
      where: { id: policyId, version: current.version },
      data: { ...input, version: { increment: 1 } },
    });
    if (r.count !== 1) throw new ConcurrentUpdateError('Policy');
    const p = await tx.retryPolicy.findUniqueOrThrow({ where: { id: policyId } });
    await tx.retryPolicyRevision.create({
      data: { policyId, version: p.version, action: 'updated', snapshot: snapshot(p), actor: actor.label },
    });
    await audit(tx, actor, access, 'retry_policy.updated', p, { changed: Object.keys(input) });
    return publicPolicy(p);
  });
}

export async function deletePolicy(db: PrismaClient, actor: Actor, access: ProjectAccess, policyId: string) {
  await db.$transaction(async (tx) => {
    const p = await tx.retryPolicy.findFirst({ where: { id: policyId, projectId: access.project.id } });
    if (!p) throw new NotFoundError('Retry policy');
    await tx.retryPolicy.delete({ where: { id: policyId } });
    await audit(tx, actor, access, 'retry_policy.deleted', p);
  });
}

export async function policyRevisions(db: Db, projectId: string, policyId: string) {
  const p = await db.retryPolicy.findFirst({ where: { id: policyId, projectId }, select: { id: true } });
  if (!p) throw new NotFoundError('Retry policy');
  return db.retryPolicyRevision.findMany({ where: { policyId }, orderBy: { version: 'desc' } });
}

/**
 * The retry configuration for a job: the best matching enabled policy (precedence in resolvePolicy), or the
 * documented default. Returns the policy id too, so decisions can be explained in the job timeline.
 */
export async function retryConfigFor(
  db: Db,
  projectId: string,
  job: { queueName: string; type: string },
): Promise<{ config: RetryConfig; policyId: string | null; policyName: string }> {
  const policies = await db.retryPolicy.findMany({ where: { projectId, enabled: true } });
  const chosen = resolvePolicy(policies, job);
  return chosen
    ? { config: chosen, policyId: chosen.id, policyName: chosen.name }
    : { config: DEFAULT_RETRY_CONFIG, policyId: null, policyName: 'default' };
}

function audit(
  tx: Prisma.TransactionClient,
  actor: Actor,
  access: ProjectAccess,
  action: string,
  p: RetryPolicy,
  extra: Record<string, unknown> = {},
) {
  return writeAudit(tx, actor, {
    action,
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'retry_policy',
    targetId: p.id,
    metadata: { name: p.name, version: p.version, ...extra },
  });
}
