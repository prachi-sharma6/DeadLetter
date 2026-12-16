import type { AlertRule, PrismaClient } from '@deadletter/db';
import { PLAN_LIMITS } from '@deadletter/shared';
import type { Mailer } from '../email/mailer';
import { decryptSecret } from '../recovery/crypto';
import { deliverWebhook } from '../recovery/webhook';

/**
 * Alert evaluation and delivery. Runs in the worker only (never in a request), triggered by outbox messages for
 * job-level events and by a leader-only tick every minute for windowed checks.
 *
 * Guarantees:
 *  - cooldown: a rule fires at most once per cooldown period, enforced with a compare-and-swap on lastTriggeredAt, so
 *    two workers evaluating at once cannot both fire;
 *  - de-duplication: one delivery per (rule, dedupe key, channel), enforced by a unique index;
 *  - every attempt is logged (AlertDelivery) with its outcome: SENT, FAILED, NOT_CONFIGURED or SUPPRESSED.
 */
export interface AlertDeps {
  db: PrismaClient;
  mailer?: Mailer;
  encryptionKey?: Buffer;
  /** Public origin, for links in alerts. */
  appOrigin: string;
  now?: () => Date;
  /** Development and tests only: lets Slack deliveries go to a local server. */
  allowPrivateNetworks?: boolean;
}

export interface Alert {
  title: string;
  message: string;
  /** Dashboard path, e.g. /o/…/p/…/jobs/… */
  path: string;
  /** Same key = same alert (never delivered twice per channel). */
  dedupeKey: string;
}

type RuleWithProject = AlertRule & {
  project: { id: string; orgId: string; slackWebhookEnc: string | null; name: string };
};

const loadRules = (db: PrismaClient, where: Parameters<PrismaClient['alertRule']['findMany']>[0]) =>
  db.alertRule.findMany({
    ...where,
    include: { project: { select: { id: true, orgId: true, slackWebhookEnc: true, name: true } } },
  }) as Promise<RuleWithProject[]>;

const matches = (rule: AlertRule, job: { queueName: string; type: string }) =>
  (!rule.queueName || rule.queueName === job.queueName) && (!rule.jobType || rule.jobType === job.type);

/**
 * Fire a rule: claim the cooldown, then deliver on each channel. Returns whether it fired. `test` skips the cooldown
 * (the "send test alert" button) without consuming it.
 */
export async function fireAlert(deps: AlertDeps, rule: RuleWithProject, alert: Alert, opts: { test?: boolean } = {}) {
  const now = (deps.now ?? (() => new Date()))();
  if (!opts.test) {
    const cutoff = new Date(now.getTime() - rule.cooldownMinutes * 60_000);
    const claimed = await deps.db.alertRule.updateMany({
      where: {
        id: rule.id,
        enabled: true,
        OR: [{ lastTriggeredAt: null }, { lastTriggeredAt: { lte: cutoff } }],
      },
      data: { lastTriggeredAt: now },
    });
    if (claimed.count === 0) return false; // in cooldown (or another worker fired it just now)
  }
  const link = `${deps.appOrigin}${alert.path}`;
  for (const channel of rule.channels) {
    // Reserve the delivery first: the unique (rule, dedupe key, channel) index makes repeats a no-op.
    const reserved = await deps.db.alertDelivery.createMany({
      data: [
        {
          ruleId: rule.id,
          projectId: rule.projectId,
          channel,
          status: 'SUPPRESSED', // replaced by the real outcome below
          severity: rule.severity,
          title: alert.title.slice(0, 200),
          message: alert.message.slice(0, 2_000),
          dedupeKey: alert.dedupeKey,
        },
      ],
      skipDuplicates: true,
    });
    if (reserved.count === 0) continue;
    const outcome = await deliver(deps, rule, channel, alert, link).catch((err: Error) => ({
      status: 'FAILED' as const,
      error: err.message,
    }));
    await deps.db.alertDelivery.updateMany({
      where: { ruleId: rule.id, dedupeKey: alert.dedupeKey, channel },
      data: { status: outcome.status, error: outcome.error?.slice(0, 500) ?? null },
    });
  }
  return true;
}

type Outcome = { status: 'SENT' | 'FAILED' | 'NOT_CONFIGURED' | 'SUPPRESSED'; error?: string };

async function deliver(
  deps: AlertDeps,
  rule: RuleWithProject,
  channel: AlertRule['channels'][number],
  alert: Alert,
  link: string,
): Promise<Outcome> {
  if (channel === 'IN_APP') {
    await deps.db.notification.create({
      data: {
        projectId: rule.projectId,
        title: alert.title,
        body: alert.message,
        severity: rule.severity,
        link: alert.path,
      },
    });
    return { status: 'SENT' };
  }
  if (channel === 'EMAIL') {
    if (!deps.mailer?.configured) return { status: 'NOT_CONFIGURED', error: 'Email is not configured on this server' };
    const org = await deps.db.organization.findUniqueOrThrow({
      where: { id: rule.project.orgId },
      select: { plan: true },
    });
    const dayStart = new Date(new Date().toISOString().slice(0, 10));
    const sentToday = await deps.db.alertDelivery.count({
      where: {
        channel: 'EMAIL',
        status: 'SENT',
        createdAt: { gte: dayStart },
        rule: { project: { orgId: rule.project.orgId } },
      },
    });
    const cap = PLAN_LIMITS[org.plan].alertEmailsPerOrgPerDay;
    if (sentToday >= cap) return { status: 'SUPPRESSED', error: `Daily alert email limit reached (${cap})` };
    const recipients = rule.recipients.length
      ? rule.recipients
      : (
          await deps.db.membership.findMany({
            where: { orgId: rule.project.orgId, role: { in: ['OWNER', 'ADMIN'] } },
            select: { user: { select: { email: true } } },
          })
        ).map((m) => m.user.email);
    for (const to of recipients) {
      await deps.mailer.send({
        to,
        subject: `[DeadLetter] ${rule.severity === 'CRITICAL' ? 'CRITICAL: ' : ''}${alert.title}`,
        text: `${alert.message}\n\nProject: ${rule.project.name}\nRule: ${rule.name}\n\n${link}\n\nYou receive this because of an alert rule in DeadLetter. Change it at ${deps.appOrigin}/o/${rule.project.orgId}/p/${rule.projectId}/alerts\n`,
      });
    }
    return { status: 'SENT' };
  }
  // SLACK
  if (!rule.project.slackWebhookEnc)
    return { status: 'NOT_CONFIGURED', error: 'No Slack webhook is set for this project' };
  if (!deps.encryptionKey) return { status: 'NOT_CONFIGURED', error: 'APP_ENCRYPTION_KEY is not set on the server' };
  const url = decryptSecret(rule.project.slackWebhookEnc, deps.encryptionKey, `slack:${rule.projectId}`);
  const emoji = { INFO: ':information_source:', WARNING: ':warning:', CRITICAL: ':rotating_light:' }[rule.severity];
  const r = await deliverWebhook({
    url,
    body: JSON.stringify({ text: `${emoji} *${alert.title}*\n${alert.message}\n<${link}|Open in DeadLetter>` }),
    headers: { 'content-type': 'application/json' },
    timeoutMs: 10_000,
    maxResponseBytes: 64 * 1024,
    allowPrivateNetworks: deps.allowPrivateNetworks,
  });
  return r.ok ? { status: 'SENT' } : { status: 'FAILED', error: r.message };
}

const jobPath = (orgId: string, projectId: string, jobId: string) => `/o/${orgId}/p/${projectId}/jobs/${jobId}`;

/** A job ended in failure (outbox message from ingestion): check the immediate rules. */
export async function onJobFailed(deps: AlertDeps, msg: { projectId: string; jobId: string; status: string }) {
  const rules = await loadRules(deps.db, {
    where: {
      projectId: msg.projectId,
      enabled: true,
      type: { in: ['CRITICAL_FAILURE', 'RETRY_EXHAUSTION', 'REPEATED_FAILURE'] },
    },
  });
  if (!rules.length) return 0;
  const job = await deps.db.job.findUnique({
    where: { id: msg.jobId },
    select: {
      id: true,
      name: true,
      type: true,
      externalId: true,
      lastErrorType: true,
      lastErrorMessage: true,
      attemptCount: true,
      queue: { select: { name: true } },
    },
  });
  if (!job) return 0;
  const shape = { queueName: job.queue.name, type: job.type };
  let fired = 0;
  for (const rule of rules.filter((r) => matches(r, shape))) {
    const error = job.lastErrorType ? `${job.lastErrorType}: ${job.lastErrorMessage ?? ''}` : 'no error recorded';
    const path = jobPath(rule.project.orgId, rule.projectId, job.id);
    if (rule.type === 'CRITICAL_FAILURE' || (rule.type === 'RETRY_EXHAUSTION' && msg.status === 'DEAD_LETTER')) {
      const verb = msg.status === 'DEAD_LETTER' ? 'ran out of retries' : 'failed';
      if (
        await fireAlert(deps, rule, {
          title: `${job.name} ${verb}`,
          message: `Job ${job.externalId} (${shape.queueName}) ${verb} after ${job.attemptCount} attempt(s). ${error}`,
          path,
          dedupeKey: `job:${job.id}:${msg.status}`,
        })
      ) {
        fired++;
      }
    } else if (rule.type === 'REPEATED_FAILURE' && (await checkRepeatedFailures(deps, rule))) {
      fired++;
    }
  }
  return fired;
}

/** A bulk operation finished. */
export async function onRecoveryComplete(deps: AlertDeps, msg: { projectId: string; bulkId: string }) {
  const rules = await loadRules(deps.db, {
    where: { projectId: msg.projectId, enabled: true, type: 'RECOVERY_COMPLETE' },
  });
  const bulk = await deps.db.bulkOperation.findUnique({ where: { id: msg.bulkId } });
  if (!bulk || !rules.length) return 0;
  let fired = 0;
  for (const rule of rules) {
    const ok = await fireAlert(deps, rule, {
      title: `Bulk ${bulk.kind.toLowerCase()} finished`,
      message: `${bulk.succeeded} of ${bulk.total} jobs ${bulk.kind === 'RETRY' ? 'retried' : 'cancelled'}, ${bulk.skipped} skipped${bulk.status === 'CANCELLED' ? ' (stopped early)' : ''}.`,
      path: `/o/${rule.project.orgId}/p/${rule.projectId}/jobs`,
      dedupeKey: `bulk:${bulk.id}`,
    });
    if (ok) fired++;
  }
  return fired;
}

const windowKey = (rule: AlertRule, now: Date) =>
  `${rule.type}:${Math.floor(now.getTime() / (rule.windowMinutes * 60_000))}`;

async function rollupSums(deps: AlertDeps, rule: AlertRule, since: Date) {
  const agg = await deps.db.jobStatsMinute.aggregate({
    where: {
      projectId: rule.projectId,
      bucket: { gte: since },
      ...(rule.queueName ? { queueName: rule.queueName } : {}),
      ...(rule.jobType ? { jobType: rule.jobType } : {}),
    },
    _sum: { succeeded: true, deadLettered: true },
  });
  return { succeeded: agg._sum.succeeded ?? 0, finalFailures: agg._sum.deadLettered ?? 0 };
}

async function checkRepeatedFailures(deps: AlertDeps, rule: RuleWithProject) {
  const now = (deps.now ?? (() => new Date()))();
  const { finalFailures } = await rollupSums(deps, rule, new Date(now.getTime() - rule.windowMinutes * 60_000));
  if (finalFailures < rule.threshold) return false;
  return fireAlert(deps, rule, {
    title: `${finalFailures} jobs failed in ${rule.windowMinutes} min${rule.queueName ? ` (${rule.queueName})` : ''}`,
    message: `${finalFailures} jobs ended in failure in the last ${rule.windowMinutes} minutes (threshold ${rule.threshold}).`,
    path: `/o/${rule.project.orgId}/p/${rule.projectId}/jobs?view=failed`,
    dedupeKey: windowKey(rule, now),
  });
}

/** Leader-only, every minute: windowed rules across all projects. Returns how many fired. */
export async function evaluatePeriodicAlerts(deps: AlertDeps): Promise<number> {
  const now = (deps.now ?? (() => new Date()))();
  const rules = await loadRules(deps.db, {
    where: { enabled: true, type: { in: ['REPEATED_FAILURE', 'ERROR_RATE', 'QUEUE_BACKLOG', 'WORKER_HEALTH'] } },
    take: 500,
  });
  let fired = 0;
  for (const rule of rules) {
    // Skip rules still in cooldown without querying anything.
    if (rule.lastTriggeredAt && now.getTime() - rule.lastTriggeredAt.getTime() < rule.cooldownMinutes * 60_000)
      continue;
    const since = new Date(now.getTime() - rule.windowMinutes * 60_000);
    const base = `/o/${rule.project.orgId}/p/${rule.projectId}`;
    let alert: Alert | null = null;
    if (rule.type === 'REPEATED_FAILURE') {
      if (await checkRepeatedFailures(deps, rule)) fired++;
      continue;
    }
    if (rule.type === 'ERROR_RATE') {
      const { succeeded, finalFailures } = await rollupSums(deps, rule, since);
      const finished = succeeded + finalFailures;
      const pct = finished ? (finalFailures / finished) * 100 : 0;
      if (finished >= 10 && pct >= rule.threshold) {
        alert = {
          title: `${pct.toFixed(1)}% of jobs are failing${rule.queueName ? ` in ${rule.queueName}` : ''}`,
          message: `${finalFailures} of ${finished} finished jobs failed in the last ${rule.windowMinutes} minutes (threshold ${rule.threshold}%).`,
          path: `${base}/analytics`,
          dedupeKey: windowKey(rule, now),
        };
      }
    } else if (rule.type === 'QUEUE_BACKLOG') {
      const waiting = await deps.db.job.count({
        where: {
          projectId: rule.projectId,
          ...(rule.queueName ? { queue: { name: rule.queueName } } : {}),
          ...(rule.jobType ? { type: rule.jobType } : {}),
          OR: [
            { status: 'QUEUED', createdAt: { lt: since } },
            { status: 'RETRYING', nextAttemptAt: { lt: since } },
          ],
        },
      });
      if (waiting >= rule.threshold) {
        alert = {
          title: `${waiting} jobs waiting over ${rule.windowMinutes} min${rule.queueName ? ` in ${rule.queueName}` : ''}`,
          message: `${waiting} jobs have been waiting to run for more than ${rule.windowMinutes} minutes (threshold ${rule.threshold}). Is your worker running?`,
          path: `${base}/queues`,
          dedupeKey: windowKey(rule, now),
        };
      }
    } else if (rule.type === 'WORKER_HEALTH') {
      const stuck = await deps.db.agentCommand.count({
        where: { projectId: rule.projectId, status: 'PENDING', createdAt: { lt: since } },
      });
      if (stuck >= rule.threshold) {
        alert = {
          title: `No agent is picking up retries`,
          message: `${stuck} attempts have waited more than ${rule.windowMinutes} minutes for an agent. Check that the DeadLetter agent is running in your app.`,
          path: `${base}/workers`,
          dedupeKey: windowKey(rule, now),
        };
      }
    }
    if (alert && (await fireAlert(deps, rule, alert))) fired++;
  }
  return fired;
}
