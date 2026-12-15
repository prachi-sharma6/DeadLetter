import { isIP } from 'node:net';
import type { Db, PrismaClient, Project, Queue } from '@deadletter/db';
import { writeAudit, type Actor } from '../audit';
import { BadRequestError, DomainError, NotFoundError } from '../errors';
import type { ProjectAccess } from '../identity/orgs';
import { encryptSecret, generateWebhookSecret } from './crypto';
import { isForbiddenAddress } from './webhook';

export const publicQueue = (q: Queue) => ({
  id: q.id,
  name: q.name,
  paused: q.paused,
  concurrency: q.concurrency,
  createdAt: q.createdAt,
});

/** Queues with live counts per status (one grouped query). */
export async function listQueues(db: Db, projectId: string) {
  const [queues, counts] = await Promise.all([
    db.queue.findMany({ where: { projectId }, orderBy: { name: 'asc' } }),
    db.job.groupBy({ by: ['queueId', 'status'], where: { projectId }, _count: { _all: true } }),
  ]);
  return queues.map((q) => ({
    ...publicQueue(q),
    counts: Object.fromEntries(counts.filter((c) => c.queueId === q.id).map((c) => [c.status, c._count._all])),
  }));
}

/** Pause a queue (DeadLetter stops dispatching its attempts) or change how many may run at once. */
export async function updateQueue(
  db: PrismaClient,
  actor: Actor,
  access: ProjectAccess,
  queueId: string,
  input: { paused?: boolean; concurrency?: number },
) {
  const r = await db.queue.updateMany({ where: { id: queueId, projectId: access.project.id }, data: input });
  if (r.count === 0) throw new NotFoundError('Queue');
  const q = await db.queue.findUniqueOrThrow({ where: { id: queueId } });
  await writeAudit(db, actor, {
    action: 'queue.updated',
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'queue',
    targetId: queueId,
    metadata: { name: q.name, ...input },
  });
  return publicQueue(q);
}

export const publicRecoverySettings = (p: Project, extra: { encryptionConfigured: boolean; agents: string[] }) => ({
  mode: p.recoveryMode,
  webhookUrl: p.webhookUrl,
  hasWebhookSecret: Boolean(p.webhookSecretEnc),
  ...extra,
});

/** Validate a webhook URL when it is saved (delivery checks resolved addresses again, against DNS rebinding). */
export function validateWebhookUrl(raw: string, opts: { allowPrivateNetworks: boolean }) {
  const url = new URL(raw);
  if (url.protocol !== 'https:' && !(opts.allowPrivateNetworks && url.protocol === 'http:')) {
    throw new BadRequestError('INVALID_WEBHOOK_URL', 'The webhook URL must use https');
  }
  if (url.username || url.password) {
    throw new BadRequestError('INVALID_WEBHOOK_URL', 'Put credentials in your handler, not in the webhook URL');
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const internalName = host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal');
  if (!opts.allowPrivateNetworks && (internalName || (isIP(host) && isForbiddenAddress(host)))) {
    throw new BadRequestError('INVALID_WEBHOOK_URL', 'The webhook URL must be a public address');
  }
  return url.toString();
}

export async function updateRecoverySettings(
  db: PrismaClient,
  actor: Actor,
  access: ProjectAccess,
  input: { mode: 'PULL' | 'PUSH'; webhookUrl?: string | null },
  opts: { allowPrivateNetworks: boolean },
) {
  const webhookUrl =
    input.webhookUrl === undefined
      ? access.project.webhookUrl
      : input.webhookUrl === null
        ? null
        : validateWebhookUrl(input.webhookUrl, opts);
  if (input.mode === 'PUSH' && !webhookUrl) {
    throw new BadRequestError('INVALID_WEBHOOK_URL', 'Push mode needs a webhook URL');
  }
  const project = await db.project.update({
    where: { id: access.project.id },
    data: { recoveryMode: input.mode, webhookUrl },
  });
  await writeAudit(db, actor, {
    action: 'project.recovery_updated',
    orgId: access.org.id,
    projectId: project.id,
    targetType: 'project',
    targetId: project.id,
    metadata: { mode: input.mode, webhookHost: webhookUrl ? new URL(webhookUrl).host : null },
  });
  return project;
}

/** Create (or replace) the webhook signing secret. Returned once; only the encrypted form is stored. */
export async function rotateWebhookSecret(
  db: PrismaClient,
  actor: Actor,
  access: ProjectAccess,
  encryptionKey: Buffer | undefined,
) {
  if (!encryptionKey) {
    throw new DomainError(
      'ENCRYPTION_NOT_CONFIGURED',
      503,
      'The server has no APP_ENCRYPTION_KEY, so webhook secrets cannot be stored safely. Ask the operator to set it.',
    );
  }
  const secret = generateWebhookSecret();
  await db.project.update({
    where: { id: access.project.id },
    data: { webhookSecretEnc: encryptSecret(secret, encryptionKey, access.project.id) },
  });
  await writeAudit(db, actor, {
    action: 'project.webhook_secret_rotated',
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'project',
    targetId: access.project.id,
  });
  return { secret };
}
