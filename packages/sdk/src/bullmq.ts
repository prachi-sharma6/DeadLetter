import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import type { DeadLetter } from './client';
import { serializeError } from './client';
import type { JobRef } from './types';

/**
 * The parts of a BullMQ `Job` the adapter reads. Structural, so the SDK does not depend on bullmq and works with any
 * BullMQ 5 version.
 */
export interface BullJobLike {
  id?: string;
  name: string;
  data: unknown;
  queueName: string;
  /** Creation time (ms); stable across retries, so it tells reused job ids apart. */
  timestamp: number;
  opts: { attempts?: number; priority?: number; delay?: number };
  /** Attempts moved to active so far, including the current one (BullMQ ≥ 5). */
  attemptsStarted?: number;
  /** Finished attempts (BullMQ increments it when an attempt fails or completes). */
  attemptsMade: number;
  processedOn?: number;
  finishedOn?: number;
}

/** The parts of a BullMQ `Worker` the adapter uses. */
export interface BullWorkerLike {
  name: string;
  on(event: 'active' | 'completed' | 'failed', listener: (...args: never[]) => void): unknown;
  off(event: 'active' | 'completed' | 'failed', listener: (...args: never[]) => void): unknown;
}

export interface InstrumentOptions {
  /** Send job data as the payload (redacted). Default true. Set false if job data must not leave your servers. */
  capturePayload?: boolean;
  /** Send return values as the job result (redacted, ≤ 16 KB). Default false. */
  captureResult?: boolean;
  /** Shown in the dashboard as the worker that ran an attempt. Default `<hostname>:<pid>`. */
  workerId?: string;
  /** Extra context sent with each job, e.g. `{ region: 'eu' }`. */
  metadata?: (job: BullJobLike) => Record<string, unknown> | undefined;
}

/** A deterministic event id, so re-reporting the same thing (e.g. after a restart) is de-duplicated by the server. */
function eventId(...parts: (string | number)[]): string {
  return `bmq_${createHash('sha256').update(parts.join('\u0001')).digest('base64url').slice(0, 32)}`;
}

/** DeadLetter id for a BullMQ job: queue + job id + creation time, unique even when job ids are reused. */
export function bullJobId(job: BullJobLike): string {
  const id = `${job.queueName}:${job.id ?? 'unknown'}:${job.timestamp}`;
  // Over the API's 200-character limit (very long custom job ids): keep a readable prefix plus a hash of the whole.
  return id.length <= 200 ? id : `${id.slice(0, 150)}:${createHash('sha256').update(id).digest('hex').slice(0, 32)}`;
}

const attemptOf = (job: BullJobLike) => Math.max(1, job.attemptsStarted ?? job.attemptsMade + 1);

/**
 * Report every job a BullMQ worker processes: enqueued (with its data), started, succeeded, failed (with the error and
 * whether BullMQ will retry it). Returns a function that removes the listeners.
 *
 *   const worker = new Worker('emails', processor, { connection });
 *   instrumentBullMQ(dl, worker);
 */
export function instrumentBullMQ(dl: DeadLetter, worker: BullWorkerLike, options: InstrumentOptions = {}): () => void {
  const workerId = options.workerId ?? `${hostname()}:${process.pid}`;
  const ref = (job: BullJobLike): JobRef => ({
    id: bullJobId(job),
    queue: job.queueName || worker.name,
    name: job.name || 'job',
    ...(job.opts.attempts ? { maxAttempts: job.opts.attempts } : {}),
  });

  const onActive = (job: BullJobLike) => {
    const jobRef = ref(job);
    const extra = options.metadata?.(job);
    // Sent on every attempt with a fixed id: the first one registers the job, later ones are duplicates. This also
    // registers jobs that were already queued when instrumentation started.
    dl.report({
      id: eventId(jobRef.id, 'enqueued'),
      type: 'job.enqueued',
      timestamp: new Date(job.timestamp).toISOString(),
      job: jobRef,
      ...((options.capturePayload ?? true) ? { payload: job.data } : {}),
      ...(job.opts.priority ? { priority: job.opts.priority } : {}),
      metadata: { bullmqJobId: job.id, ...extra },
      ...(job.opts.delay ? { runAt: new Date(job.timestamp + job.opts.delay).toISOString() } : {}),
    });
    const attempt = attemptOf(job);
    dl.report({
      id: eventId(jobRef.id, attempt, 'started'),
      type: 'job.started',
      timestamp: new Date(job.processedOn ?? Date.now()).toISOString(),
      job: jobRef,
      attempt,
      workerId,
    });
  };

  const onCompleted = (job: BullJobLike, result: unknown) => {
    const jobRef = ref(job);
    const attempt = attemptOf(job);
    const finishedOn = job.finishedOn ?? Date.now();
    dl.report({
      id: eventId(jobRef.id, attempt, 'succeeded'),
      type: 'job.succeeded',
      timestamp: new Date(finishedOn).toISOString(),
      job: jobRef,
      attempt,
      ...(job.processedOn ? { durationMs: Math.max(0, finishedOn - job.processedOn) } : {}),
      ...(options.captureResult ? { result } : {}),
    });
  };

  const onFailed = (job: BullJobLike | undefined, err: Error) => {
    if (!job) return; // BullMQ emits failures it cannot tie to a job (e.g. lost locks); nothing to report
    const jobRef = ref(job);
    const attempt = attemptOf(job);
    const unrecoverable = err?.name === 'UnrecoverableError';
    // Mirrors BullMQ's own decision (Job.shouldRetryJob): attemptsMade already counts this failure.
    const willRetry = !unrecoverable && job.attemptsMade < (job.opts.attempts ?? 1);
    const now = Date.now();
    dl.report({
      id: eventId(jobRef.id, attempt, 'failed'),
      type: 'job.failed',
      timestamp: new Date(job.finishedOn ?? now).toISOString(),
      job: jobRef,
      attempt,
      ...(job.processedOn ? { durationMs: Math.max(0, (job.finishedOn ?? now) - job.processedOn) } : {}),
      error: serializeError(err),
      willRetry,
      ...(unrecoverable ? { retryable: false } : {}),
    });
  };

  const listeners = [
    ['active', onActive],
    ['completed', onCompleted],
    ['failed', onFailed],
  ] as const;
  for (const [event, fn] of listeners) worker.on(event, fn);
  return () => {
    for (const [event, fn] of listeners) worker.off(event, fn);
  };
}
