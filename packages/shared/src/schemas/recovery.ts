import { z } from 'zod';
import { BACKOFF_STRATEGIES, JITTER_MODES, RETRY_LIMITS } from '../domain/retry';
import { JOB_STATUSES } from '../domain/status';
import { eventIdSchema, jobErrorSchema } from './ingest';

/** Retry policies, recovery operations, executors and the pull-agent protocol (Phase 4). */

const errorPatterns = z.array(z.string().trim().min(1).max(200)).max(50).default([]);

export const retryPolicySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    /** null = every queue / every job type */
    queueName: z.string().trim().min(1).max(100).nullable().default(null),
    jobType: z.string().trim().min(1).max(200).nullable().default(null),
    maxAttempts: z.number().int().min(1).max(RETRY_LIMITS.maxAttempts),
    initialDelayMs: z.number().int().min(0).max(RETRY_LIMITS.maxDelayMs),
    maxDelayMs: z.number().int().min(0).max(RETRY_LIMITS.maxDelayMs),
    backoff: z.enum(BACKOFF_STRATEGIES).default('EXPONENTIAL'),
    jitter: z.enum(JITTER_MODES).default('EQUAL'),
    retryableErrors: errorPatterns,
    nonRetryableErrors: errorPatterns,
    priority: z.number().int().min(-1000).max(1000).default(0),
    enabled: z.boolean().default(true),
  })
  .refine((p) => p.maxDelayMs >= p.initialDelayMs, { path: ['maxDelayMs'], message: 'Must be ≥ initialDelayMs' });
export type RetryPolicyInput = z.output<typeof retryPolicySchema>;
export const updateRetryPolicySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  queueName: z.string().trim().min(1).max(100).nullable().optional(),
  jobType: z.string().trim().min(1).max(200).nullable().optional(),
  maxAttempts: z.number().int().min(1).max(RETRY_LIMITS.maxAttempts).optional(),
  initialDelayMs: z.number().int().min(0).max(RETRY_LIMITS.maxDelayMs).optional(),
  maxDelayMs: z.number().int().min(0).max(RETRY_LIMITS.maxDelayMs).optional(),
  backoff: z.enum(BACKOFF_STRATEGIES).optional(),
  jitter: z.enum(JITTER_MODES).optional(),
  retryableErrors: errorPatterns.optional(),
  nonRetryableErrors: errorPatterns.optional(),
  priority: z.number().int().min(-1000).max(1000).optional(),
  enabled: z.boolean().optional(),
});

const idempotencyKey = z
  .string()
  .regex(/^[\x21-\x7e]{1,200}$/, 'Use 1-200 printable characters')
  .optional()
  .describe('Repeating a request with the same key returns the first result (safe double-clicks and retries).');
const note = z.string().trim().max(500).optional();

export const retryJobSchema = z.object({ idempotencyKey, note });
export const cancelJobSchema = z.object({ reason: z.string().trim().max(500).optional() });
export const replayJobSchema = z.object({
  idempotencyKey,
  note,
  payload: z.unknown().optional().describe('Run the copy with this payload instead of the stored one.'),
  /** Replaying a job that already succeeded may repeat its side effects (a second email, a second charge). */
  acknowledgeCompleted: z.boolean().default(false),
  /** Skip the check that an override payload has the same shape (keys and value types) as the original. */
  allowShapeChange: z.boolean().default(false),
});

export const jobFilterSchema = z.object({
  status: z.array(z.enum(JOB_STATUSES)).max(7).optional(),
  queue: z.string().max(100).optional(),
  type: z.string().max(200).optional(),
  errorGroupId: z.uuid().optional(),
  createdAfter: z.iso.datetime({ offset: true }).optional(),
  createdBefore: z.iso.datetime({ offset: true }).optional(),
});
export type JobFilter = z.output<typeof jobFilterSchema>;

export const BULK_MAX_IDS = 1_000;
export const bulkOperationSchema = z
  .object({
    kind: z.enum(['RETRY', 'CANCEL']),
    jobIds: z.array(z.uuid()).min(1).max(BULK_MAX_IDS).optional(),
    filter: jobFilterSchema.optional(),
  })
  .refine((b) => Boolean(b.jobIds) !== Boolean(b.filter), {
    path: ['jobIds'],
    message: 'Send either jobIds or filter',
  });

const csv = <T extends z.ZodType>(item: T) =>
  z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(item));
export const jobListQuerySchema = z.object({
  status: csv(z.enum(JOB_STATUSES)).optional(),
  queue: z.string().max(100).optional(),
  type: z.string().max(200).optional(),
  errorGroupId: z.uuid().optional(),
  q: z.string().trim().max(200).optional().describe('Search your job id or name (prefix).'),
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const updateQueueSchema = z.object({
  paused: z.boolean().optional(),
  concurrency: z.number().int().min(1).max(100).optional(),
});

export const recoverySettingsSchema = z.object({
  mode: z.enum(['PULL', 'PUSH']),
  webhookUrl: z
    .url({ protocol: /^https?$/ })
    .max(2_000)
    .nullable()
    .optional(),
});

/** POST /v1/jobs: ask DeadLetter to run a job (MANAGED mode) through the project's executor. */
export const submitJobSchema = z
  .object({
    id: z.string().min(1).max(200).describe('Your id for the job; submitting the same id again returns the job.'),
    queue: z.string().trim().min(1).max(100),
    name: z.string().trim().min(1).max(200),
    type: z.string().trim().min(1).max(200).optional(),
    payload: z.unknown().optional(),
    metadata: z.record(z.string().max(100), z.unknown()).optional(),
    priority: z.number().int().min(-1_000_000).max(1_000_000).optional(),
    runAt: z.iso.datetime({ offset: true }).optional().describe('Delay the first attempt until this time.'),
  })
  .meta({ id: 'SubmitJob' });

export const commandsQuerySchema = z.object({
  wait: z.coerce.number().int().min(0).max(25).default(20).describe('Seconds to wait for work (long poll).'),
  max: z.coerce.number().int().min(1).max(20).default(5),
  agentId: z
    .string()
    .regex(/^[A-Za-z0-9._:@-]{1,100}$/)
    .optional(),
});

export const commandAckSchema = z.object({
  status: z
    .enum(['running', 'done', 'failed'])
    .describe('running = still working (extends the lease); done/failed = finished.'),
  error: jobErrorSchema.optional().describe('Why the agent could not run the job (e.g. no handler).'),
  /** The agent could not run it at all and retrying will not help (e.g. no handler registered). */
  permanent: z.boolean().default(false),
  /** Done means the job was handed to the customer's own queue (e.g. BullMQ retry); its events will follow. */
  handedOff: z.boolean().default(false),
});

export const commandViewSchema = z
  .object({
    id: z.uuid(),
    attempt: z.number().int(),
    trigger: z.enum(['INITIAL', 'AUTO_RETRY', 'MANUAL_RETRY', 'REPLAY']),
    leaseUntil: z.iso.datetime(),
    job: z.object({
      id: z.uuid(),
      externalId: z.string(),
      queue: z.string(),
      name: z.string(),
      type: z.string(),
      maxAttempts: z.number().int(),
    }),
    payload: z.unknown(),
    metadata: z.record(z.string(), z.unknown()),
    /** Report the attempt's events with this id prefix so re-deliveries are de-duplicated. */
    eventIdPrefix: eventIdSchema,
  })
  .meta({ id: 'Command' });
export type CommandView = z.output<typeof commandViewSchema>;
