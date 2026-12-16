import type { AlertRule, Db, PrismaClient } from '@deadletter/db';
import { ALERT_DEFAULTS, type AlertRuleInput, type updateAlertRuleSchema } from '@deadletter/shared';
import type { z } from 'zod';
import { writeAudit, type Actor } from '../audit';
import { DomainError, NotFoundError, QuotaExceededError } from '../errors';
import type { ProjectAccess } from '../identity/orgs';
import { encryptSecret } from '../recovery/crypto';
import { fireAlert, type AlertDeps } from './engine';

export const MAX_ALERT_RULES_PER_PROJECT = 25;

export const publicAlertRule = (r: AlertRule) => ({
  id: r.id,
  name: r.name,
  type: r.type,
  severity: r.severity,
  channels: r.channels,
  queueName: r.queueName,
  jobType: r.jobType,
  threshold: r.threshold,
  windowMinutes: r.windowMinutes,
  cooldownMinutes: r.cooldownMinutes,
  recipients: r.recipients,
  enabled: r.enabled,
  lastTriggeredAt: r.lastTriggeredAt,
  createdAt: r.createdAt,
});

export async function listAlertRules(db: Db, projectId: string) {
  return (await db.alertRule.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } })).map(publicAlertRule);
}

export async function createAlertRule(db: PrismaClient, actor: Actor, access: ProjectAccess, input: AlertRuleInput) {
  if ((await db.alertRule.count({ where: { projectId: access.project.id } })) >= MAX_ALERT_RULES_PER_PROJECT) {
    throw new QuotaExceededError(`A project can have at most ${MAX_ALERT_RULES_PER_PROJECT} alert rules`);
  }
  const d = ALERT_DEFAULTS[input.type];
  const rule = await db.alertRule.create({
    data: {
      projectId: access.project.id,
      name: input.name,
      type: input.type,
      severity: input.severity,
      channels: [...new Set(input.channels)],
      queueName: input.queueName ?? null,
      jobType: input.jobType ?? null,
      threshold: input.threshold ?? d.threshold,
      windowMinutes: input.windowMinutes ?? d.windowMinutes,
      cooldownMinutes: input.cooldownMinutes ?? d.cooldownMinutes,
      recipients: input.recipients,
      enabled: input.enabled,
    },
  });
  await writeAudit(db, actor, {
    action: 'alert_rule.created',
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'alert_rule',
    targetId: rule.id,
    metadata: { name: rule.name, type: rule.type, channels: rule.channels },
  });
  return publicAlertRule(rule);
}

export async function updateAlertRule(
  db: PrismaClient,
  actor: Actor,
  access: ProjectAccess,
  ruleId: string,
  input: z.output<typeof updateAlertRuleSchema>,
) {
  const r = await db.alertRule.updateMany({
    where: { id: ruleId, projectId: access.project.id },
    data: { ...input, ...(input.channels ? { channels: [...new Set(input.channels)] } : {}) },
  });
  if (r.count === 0) throw new NotFoundError('Alert rule');
  await writeAudit(db, actor, {
    action: 'alert_rule.updated',
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'alert_rule',
    targetId: ruleId,
    metadata: { changed: Object.keys(input) },
  });
  return publicAlertRule(await db.alertRule.findUniqueOrThrow({ where: { id: ruleId } }));
}

export async function deleteAlertRule(db: PrismaClient, actor: Actor, access: ProjectAccess, ruleId: string) {
  const r = await db.alertRule.deleteMany({ where: { id: ruleId, projectId: access.project.id } });
  if (r.count === 0) throw new NotFoundError('Alert rule');
  await writeAudit(db, actor, {
    action: 'alert_rule.deleted',
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'alert_rule',
    targetId: ruleId,
  });
}

/** Send a test alert through the rule's channels now (ignores and keeps the cooldown). */
export async function testAlertRule(deps: AlertDeps, access: ProjectAccess, ruleId: string) {
  const rule = await deps.db.alertRule.findFirst({
    where: { id: ruleId, projectId: access.project.id },
    include: { project: { select: { id: true, orgId: true, slackWebhookEnc: true, name: true } } },
  });
  if (!rule) throw new NotFoundError('Alert rule');
  const dedupeKey = `test:${Date.now()}`;
  await fireAlert(
    deps,
    rule,
    {
      title: `Test alert: ${rule.name}`,
      message: 'This is a test from DeadLetter. If you can read it, this channel works.',
      path: `/o/${access.org.id}/p/${access.project.id}/alerts`,
      dedupeKey,
    },
    { test: true },
  );
  return deps.db.alertDelivery.findMany({
    where: { ruleId, dedupeKey },
    select: { channel: true, status: true, error: true },
  });
}

/** Delivery log, newest first. */
export async function listAlertDeliveries(db: Db, projectId: string, query: { cursor?: string; limit: number }) {
  const rows = await db.alertDelivery.findMany({
    where: { projectId, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    include: { rule: { select: { name: true } } },
  });
  const items = rows.slice(0, query.limit).map(({ rule, ...d }) => ({ ...d, ruleName: rule?.name ?? null }));
  return { items, nextCursor: rows.length > query.limit ? items.at(-1)!.id : null };
}

export async function alertSettings(db: Db, projectId: string, encryptionConfigured: boolean) {
  const p = await db.project.findUniqueOrThrow({ where: { id: projectId }, select: { slackWebhookEnc: true } });
  return { slackConfigured: Boolean(p.slackWebhookEnc), encryptionConfigured };
}

/** Store (encrypted) or remove the project's Slack incoming-webhook URL. */
export async function setSlackWebhook(
  db: PrismaClient,
  actor: Actor,
  access: ProjectAccess,
  url: string | null,
  encryptionKey: Buffer | undefined,
) {
  if (url && !encryptionKey) {
    throw new DomainError(
      'ENCRYPTION_NOT_CONFIGURED',
      503,
      'The server has no APP_ENCRYPTION_KEY, so the Slack webhook cannot be stored safely. Ask the operator to set it.',
    );
  }
  await db.project.update({
    where: { id: access.project.id },
    data: { slackWebhookEnc: url ? encryptSecret(url, encryptionKey!, `slack:${access.project.id}`) : null },
  });
  await writeAudit(db, actor, {
    action: url ? 'project.slack_configured' : 'project.slack_removed',
    orgId: access.org.id,
    projectId: access.project.id,
    targetType: 'project',
    targetId: access.project.id,
  });
  return alertSettings(db, access.project.id, Boolean(encryptionKey));
}

// ───────────────────────────── in-app notifications ─────────────────────────────

/** Recent notifications of a project with the unread count (shared by the team: reading one marks it for all). */
export async function listNotifications(db: Db, projectId: string) {
  const [items, unread] = await Promise.all([
    db.notification.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, take: 50 }),
    db.notification.count({ where: { projectId, readAt: null } }),
  ]);
  return { unread, items };
}

export async function markNotificationsRead(db: Db, projectId: string, input: { ids?: string[]; all?: boolean }) {
  const r = await db.notification.updateMany({
    where: { projectId, readAt: null, ...(input.all ? {} : { id: { in: input.ids ?? [] } }) },
    data: { readAt: new Date() },
  });
  return { marked: r.count };
}
