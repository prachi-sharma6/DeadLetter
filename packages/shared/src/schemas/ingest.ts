import { z } from 'zod';
import { JOB_STATUSES } from '../domain/status';

/**
 * Public ingestion API (/v1) request and response shapes. These schemas are the single source for validation, the
 * OpenAPI document and the SDK's types, so the three cannot drift apart.
 */
export const INGEST_LIMITS = {
  batchMaxEvents: 100,
  externalIdMax: 200,
  queueMax: 100,
  nameMax: 200,
  /** Longer error messages and stacks are truncated, not rejected: losing a failure report is worse. */
  errorMessageMax: 2_000,
  stackMax: 16_384,
  logMessageMax: 2_000,
  /** Serialized size caps; the payload cap comes from the plan (PLAN_LIMITS.maxPayloadBytes). */
  metadataMaxBytes: 4_096,
  resultMaxBytes: 16_384,
  /** Timestamps further in the future than this are rejected (clock skew allowance). */
  maxClockSkewMs: 5 * 60_000,
} as const;

export const INGEST_EVENT_TYPES = [
  'job.enqueued',
  'job.started',
  'job.succeeded',
  'job.failed',
  'job.cancelled',
  'job.log',
] as const;
export type IngestEventType = (typeof INGEST_EVENT_TYPES)[number];

const truncate = (max: number) => (s: string) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const name = (max: number) => z.string().trim().min(1).max(max);

export const eventIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9._:-]{1,128}$/, 'Use 1-128 letters, digits, ".", "_", ":" or "-"')
  .describe('Your unique id for this event. Sending the same id again is a no-op, which makes retries safe.');

export const jobRefSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(INGEST_LIMITS.externalIdMax)
      .describe('Your id for the job, unique within the project (e.g. "emails:42:1734254400000").'),
    queue: name(INGEST_LIMITS.queueMax).describe('Queue the job belongs to; created on first use.'),
    name: name(INGEST_LIMITS.nameMax).describe('Job name shown in the dashboard, e.g. "send-welcome-email".'),
    type: name(INGEST_LIMITS.nameMax).optional().describe('Job type for grouping and policies; defaults to `name`.'),
    maxAttempts: z.number().int().min(1).max(10_000).optional().describe('Attempts your runtime allows.'),
  })
  .describe('The job this event is about. Any event creates the job if it does not exist yet.');

const base = {
  id: eventIdSchema.optional(),
  timestamp: z.iso
    .datetime({ offset: true })
    .optional()
    .describe('When it happened (ISO 8601). Defaults to the time the server receives it.'),
  job: jobRefSchema,
};
const attempt = z.number().int().min(1).max(100_000).describe('1-based attempt number.');
const durationMs = z
  .number()
  .int()
  .min(0)
  .max(30 * 24 * 60 * 60_000)
  .optional();

export const jobErrorSchema = z.object({
  type: name(200).default('Error').describe('Error class or code, e.g. "TimeoutError". Used for grouping.'),
  message: z.string().max(100_000).overwrite(truncate(INGEST_LIMITS.errorMessageMax)).default(''),
  stack: z.string().max(1_000_000).overwrite(truncate(INGEST_LIMITS.stackMax)).optional(),
});

export const enqueuedEventSchema = z.object({
  ...base,
  type: z.literal('job.enqueued'),
  payload: z.unknown().optional().describe('Job input. Stored redacted; larger than the plan limit is rejected.'),
  priority: z.number().int().min(-1_000_000).max(1_000_000).optional(),
  metadata: z.record(z.string().max(100), z.unknown()).optional().describe('Small key/value context (≤ 4 KB).'),
  runAt: z.iso.datetime({ offset: true }).optional().describe('For delayed jobs: when the first attempt is due.'),
});

export const startedEventSchema = z.object({
  ...base,
  type: z.literal('job.started'),
  attempt,
  workerId: z.string().max(200).optional(),
});

export const succeededEventSchema = z.object({
  ...base,
  type: z.literal('job.succeeded'),
  attempt,
  durationMs,
  result: z.unknown().optional().describe('Job output (≤ 16 KB serialized, otherwise only its size is kept).'),
});

export const failedEventSchema = z.object({
  ...base,
  type: z.literal('job.failed'),
  attempt,
  durationMs,
  error: jobErrorSchema,
  willRetry: z.boolean().default(false).describe('Your runtime will run another attempt automatically.'),
  retryable: z.boolean().optional().describe('false = the error is permanent (job becomes FAILED, not DEAD_LETTER).'),
  nextAttemptAt: z.iso.datetime({ offset: true }).optional().describe('When the automatic retry is due, if known.'),
});

export const cancelledEventSchema = z.object({
  ...base,
  type: z.literal('job.cancelled'),
  reason: z.string().max(500).optional(),
});

export const logEventSchema = z.object({
  ...base,
  type: z.literal('job.log'),
  level: z.enum(['info', 'warn', 'error']).default('info'),
  message: z.string().min(1).overwrite(truncate(INGEST_LIMITS.logMessageMax)),
  data: z.record(z.string().max(100), z.unknown()).optional(),
});

export const ingestEventSchema = z
  .discriminatedUnion('type', [
    enqueuedEventSchema,
    startedEventSchema,
    succeededEventSchema,
    failedEventSchema,
    cancelledEventSchema,
    logEventSchema,
  ])
  .meta({ id: 'Event' });
export type IngestEvent = z.output<typeof ingestEventSchema>;
export type IngestEventInput = z.input<typeof ingestEventSchema>;

/** Documented shape of a batch. Parsing validates the envelope first and each event separately (see the API). */
export const batchRequestSchema = z.object({
  events: z.array(ingestEventSchema).min(1).max(INGEST_LIMITS.batchMaxEvents),
});
export const batchEnvelopeSchema = z.object({
  events: z.array(z.unknown()).min(1, 'Send at least one event').max(INGEST_LIMITS.batchMaxEvents),
});

export const EVENT_RESULT_STATUSES = ['accepted', 'duplicate', 'rejected'] as const;
export const eventResultSchema = z
  .object({
    index: z.number().int().describe('Position of the event in the request.'),
    id: z.string().optional().describe('The event id you sent.'),
    status: z.enum(EVENT_RESULT_STATUSES),
    jobId: z.uuid().optional().describe('DeadLetter id of the job.'),
    jobStatus: z.enum(JOB_STATUSES).optional().describe('Job status after this event.'),
    note: z.string().optional().describe('Why an accepted event did not change the job (late or repeated).'),
    error: z.object({ code: z.string(), message: z.string() }).optional(),
  })
  .meta({ id: 'EventResult' });
export type EventResult = z.output<typeof eventResultSchema>;

export const batchResponseSchema = z.object({
  data: z.object({
    accepted: z.number().int(),
    duplicates: z.number().int(),
    rejected: z.number().int(),
    results: z.array(eventResultSchema),
  }),
});

export const eventResponseSchema = z.object({ data: eventResultSchema });

export const jobViewSchema = z
  .object({
    id: z.uuid(),
    externalId: z.string(),
    queue: z.string(),
    name: z.string(),
    type: z.string(),
    status: z.enum(JOB_STATUSES),
    attemptCount: z.number().int(),
    maxAttempts: z.number().int(),
    lastError: z.object({ type: z.string().nullable(), message: z.string().nullable() }).nullable(),
    createdAt: z.iso.datetime(),
    firstStartedAt: z.iso.datetime().nullable(),
    finishedAt: z.iso.datetime().nullable(),
    nextAttemptAt: z.iso.datetime().nullable(),
    attempts: z.array(
      z.object({
        attempt: z.number().int(),
        status: z.enum(['RUNNING', 'SUCCEEDED', 'FAILED', 'ABANDONED']),
        startedAt: z.iso.datetime(),
        finishedAt: z.iso.datetime().nullable(),
        durationMs: z.number().int().nullable(),
        errorType: z.string().nullable(),
        errorMessage: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'Job' });
export type JobView = z.output<typeof jobViewSchema>;

export const projectInfoSchema = z.object({
  data: z.object({
    project: z.object({ id: z.uuid(), name: z.string(), slug: z.string() }),
    key: z.object({ prefix: z.string(), scopes: z.array(z.string()) }),
    limits: z.object({ jobsPerDay: z.number().int(), maxPayloadBytes: z.number().int(), jobsToday: z.number().int() }),
  }),
});

export const errorResponseSchema = z
  .object({
    error: z.object({
      code: z.string().describe('Stable machine-readable code, e.g. VALIDATION_ERROR, RATE_LIMITED.'),
      message: z.string(),
      details: z.record(z.string(), z.unknown()).optional(),
      requestId: z.string().describe('Quote this when contacting support.'),
    }),
  })
  .meta({ id: 'Error' });
