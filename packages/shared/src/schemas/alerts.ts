import { z } from 'zod';
import { emailSchema } from './auth';

/**
 * Alert rules. What each type watches and what its numbers mean:
 *   CRITICAL_FAILURE   any job ends FAILED or DEAD_LETTER                          (immediate; threshold unused)
 *   RETRY_EXHAUSTION   a job runs out of retries (DEAD_LETTER)                      (immediate; threshold unused)
 *   REPEATED_FAILURE   ≥ threshold jobs end in failure within windowMinutes        (immediate + checked every minute)
 *   ERROR_RATE         ≥ threshold % of finished jobs failed within windowMinutes   (every minute; needs ≥ 10 finished)
 *   QUEUE_BACKLOG      ≥ threshold jobs waiting longer than windowMinutes           (every minute)
 *   WORKER_HEALTH      ≥ threshold attempts waiting for an agent longer than windowMinutes (every minute)
 *   RECOVERY_COMPLETE  a bulk retry or cancel finished                              (immediate; threshold unused)
 * cooldownMinutes stops a rule from firing again too soon; queueName / jobType narrow it to one queue or type.
 */
export const ALERT_TYPES = [
  'CRITICAL_FAILURE',
  'RETRY_EXHAUSTION',
  'REPEATED_FAILURE',
  'ERROR_RATE',
  'QUEUE_BACKLOG',
  'WORKER_HEALTH',
  'RECOVERY_COMPLETE',
] as const;
export type AlertType = (typeof ALERT_TYPES)[number];
export const SEVERITIES = ['INFO', 'WARNING', 'CRITICAL'] as const;
export const ALERT_CHANNELS = ['IN_APP', 'EMAIL', 'SLACK'] as const;

/** Sensible starting numbers per type, used when a rule omits them. */
export const ALERT_DEFAULTS: Record<AlertType, { threshold: number; windowMinutes: number; cooldownMinutes: number }> =
  {
    CRITICAL_FAILURE: { threshold: 1, windowMinutes: 5, cooldownMinutes: 15 },
    RETRY_EXHAUSTION: { threshold: 1, windowMinutes: 5, cooldownMinutes: 15 },
    REPEATED_FAILURE: { threshold: 5, windowMinutes: 15, cooldownMinutes: 30 },
    ERROR_RATE: { threshold: 20, windowMinutes: 15, cooldownMinutes: 60 },
    QUEUE_BACKLOG: { threshold: 100, windowMinutes: 10, cooldownMinutes: 60 },
    WORKER_HEALTH: { threshold: 1, windowMinutes: 10, cooldownMinutes: 60 },
    RECOVERY_COMPLETE: { threshold: 1, windowMinutes: 5, cooldownMinutes: 0 },
  };

const optionalName = z
  .string()
  .trim()
  .max(200)
  .transform((s) => s || null)
  .nullable()
  .optional();

export const alertRuleSchema = z.object({
  name: z.string().trim().min(1).max(80),
  type: z.enum(ALERT_TYPES),
  severity: z.enum(SEVERITIES).default('WARNING'),
  channels: z.array(z.enum(ALERT_CHANNELS)).min(1, 'Choose at least one channel').max(3).default(['IN_APP']),
  queueName: optionalName,
  jobType: optionalName,
  threshold: z.number().int().min(1).max(1_000_000).optional(),
  windowMinutes: z.number().int().min(1).max(1_440).optional(),
  cooldownMinutes: z.number().int().min(0).max(1_440).optional(),
  /** Email recipients; empty = the organization's owners and admins. */
  recipients: z.array(emailSchema).max(10).default([]),
  enabled: z.boolean().default(true),
});
export type AlertRuleInput = z.output<typeof alertRuleSchema>;
export const updateAlertRuleSchema = alertRuleSchema.partial().omit({ type: true });

export const alertSettingsSchema = z.object({
  /** Slack "Incoming Webhook" URL; null removes it. */
  slackWebhookUrl: z
    .url()
    .refine((u) => /^https:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9/_-]+$/.test(u), {
      message: 'Use a Slack Incoming Webhook URL (https://hooks.slack.com/services/…)',
    })
    .nullable(),
});

export const analyticsQuerySchema = z.object({
  range: z.enum(['1h', '24h', '7d', '30d']).default('24h'),
  queue: z.string().max(100).optional(),
  type: z.string().max(200).optional(),
});

export const markNotificationsReadSchema = z
  .object({ ids: z.array(z.uuid()).max(100).optional(), all: z.boolean().optional() })
  .refine((b) => Boolean(b.ids?.length) !== Boolean(b.all), { message: 'Send ids or all: true' });
