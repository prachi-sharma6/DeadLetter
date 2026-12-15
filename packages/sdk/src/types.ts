/**
 * Event shapes sent to `POST /v1/events/batch`. Written out by hand so the published package has no dependencies;
 * `types.test.ts` proves at compile time that they match the server's schemas.
 */

/** The job an event is about. Any event creates the job in DeadLetter if it does not exist yet. */
export interface JobRef {
  /** Your id for the job, unique within the project (max 200 characters). */
  id: string;
  /** Queue name (max 100 characters). */
  queue: string;
  /** Job name shown in the dashboard, e.g. `send-welcome-email`. */
  name: string;
  /** Job type for grouping; defaults to `name`. */
  type?: string;
  /** How many attempts your runtime allows. */
  maxAttempts?: number;
}

export interface JobErrorInfo {
  /** Error class or code, e.g. `TimeoutError`. Used to group failures. */
  type?: string;
  message?: string;
  stack?: string;
}

interface EventBase {
  /** Unique event id; the SDK generates one. Re-sending the same id is a no-op on the server. */
  id?: string;
  /** ISO 8601 time it happened; the SDK fills in the current time. */
  timestamp?: string;
  job: JobRef;
}

export interface EnqueuedEvent extends EventBase {
  type: 'job.enqueued';
  payload?: unknown;
  priority?: number;
  metadata?: Record<string, unknown>;
  /** ISO time a delayed job is due. */
  runAt?: string;
}

export interface StartedEvent extends EventBase {
  type: 'job.started';
  /** 1-based attempt number. */
  attempt: number;
  workerId?: string;
}

export interface SucceededEvent extends EventBase {
  type: 'job.succeeded';
  attempt: number;
  durationMs?: number;
  result?: unknown;
}

export interface FailedEvent extends EventBase {
  type: 'job.failed';
  attempt: number;
  durationMs?: number;
  error: JobErrorInfo;
  /** Your runtime will run another attempt automatically. */
  willRetry?: boolean;
  /** `false` marks the error as permanent (the job becomes FAILED rather than DEAD_LETTER). */
  retryable?: boolean;
  nextAttemptAt?: string;
}

export interface CancelledEvent extends EventBase {
  type: 'job.cancelled';
  reason?: string;
}

export interface LogEvent extends EventBase {
  type: 'job.log';
  level?: 'info' | 'warn' | 'error';
  message: string;
  data?: Record<string, unknown>;
}

export type DeadLetterEvent = EnqueuedEvent | StartedEvent | SucceededEvent | FailedEvent | CancelledEvent | LogEvent;

/** Per-event outcome returned by the server. */
export interface EventResult {
  index: number;
  id?: string;
  status: 'accepted' | 'duplicate' | 'rejected';
  jobId?: string;
  jobStatus?: string;
  note?: string;
  error?: { code: string; message: string };
}

/** Minimal logger interface; `console` works. The SDK never passes API keys or payloads to it. */
export interface DeadLetterLogger {
  warn(message: string): void;
  error(message: string): void;
  debug?(message: string): void;
}
