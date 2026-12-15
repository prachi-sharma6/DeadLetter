import { isTerminal, nextStatuses, type JobStatus } from './status';

/**
 * How a job in REPORTED mode (the customer's runtime runs it and reports what happened) reacts to an attempt event.
 *
 * Events arrive late, twice and out of order: the SDK batches them, retries failed sends, and many workers report at
 * once. The rules below make the outcome independent of that:
 *  - Attempt numbers order events. An event for an older attempt only completes that attempt's history; it never
 *    moves the job backwards.
 *  - A finished attempt stays finished: a repeated or contradictory event for it changes nothing.
 *  - COMPLETED and CANCELLED are terminal. Late events are kept in the timeline but do not reopen the job.
 *  - The client's runtime owns retries in this mode, so a failure is RETRYING when it says it will retry, FAILED when
 *    it says the error is not retryable, and DEAD_LETTER (retries exhausted) otherwise.
 * A missed event never blocks progress: the job moves along the shortest legal path of the state machine, e.g. a
 * success reported for a QUEUED job passes through PROCESSING.
 */
export type AttemptEventKind = 'started' | 'succeeded' | 'failed';
export type AttemptRowStatus = 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'ABANDONED';

export interface ReportedJobState {
  status: JobStatus;
  /** Highest attempt number seen so far (0 before the first attempt). */
  attemptCount: number;
}

export type ReportEvent =
  | { kind: 'cancelled' }
  | { kind: 'started' | 'succeeded'; attempt: number }
  | { kind: 'failed'; attempt: number; willRetry: boolean; retryable?: boolean };

export interface ReportOutcome {
  /** Job status after the event (unchanged when the event does not move the job). */
  status: JobStatus;
  attemptCount: number;
  /** Whether the event's attempt row should be written. */
  recordAttempt: boolean;
  /** Why the job did not move as the event asked; shown in the job's timeline. */
  note?: string;
}

/** Shortest legal path from `from` to `to` (excluding `from`), or null if `to` cannot be reached. */
export function statusPath(from: JobStatus, to: JobStatus): JobStatus[] | null {
  if (from === to) return [];
  const prev = new Map<JobStatus, JobStatus>();
  const queue: JobStatus[] = [from];
  const seen = new Set<JobStatus>([from]);
  while (queue.length) {
    const s = queue.shift()!;
    for (const n of nextStatuses(s)) {
      if (seen.has(n)) continue;
      seen.add(n);
      prev.set(n, s);
      if (n === to) {
        const path: JobStatus[] = [n];
        for (let p = s; p !== from; p = prev.get(p)!) path.unshift(p);
        return path;
      }
      queue.push(n);
    }
  }
  return null;
}

export function failureOutcome(e: { willRetry: boolean; retryable?: boolean }): JobStatus {
  if (e.willRetry) return 'RETRYING';
  return e.retryable === false ? 'FAILED' : 'DEAD_LETTER';
}

const SIMPLE_TARGET = { cancelled: 'CANCELLED', started: 'PROCESSING', succeeded: 'COMPLETED' } as const;

function target(e: ReportEvent): JobStatus {
  return e.kind === 'failed' ? failureOutcome(e) : SIMPLE_TARGET[e.kind];
}

/**
 * Decide what an event does to a job. `attemptRow` is the current status of the event's attempt row (null if it does
 * not exist yet). Pure: the caller loads the state under a row lock and applies the outcome in the same transaction.
 */
export function planReport(
  job: ReportedJobState,
  event: ReportEvent,
  attemptRow: AttemptRowStatus | null = null,
): ReportOutcome {
  const keep = (note: string, recordAttempt: boolean): ReportOutcome => ({
    status: job.status,
    attemptCount: job.attemptCount,
    recordAttempt,
    note,
  });

  if (event.kind === 'cancelled') {
    return isTerminal(job.status)
      ? keep(`Job is already ${job.status}`, false)
      : { status: 'CANCELLED', attemptCount: job.attemptCount, recordAttempt: false };
  }

  const n = event.attempt;
  if (attemptRow && attemptRow !== 'RUNNING') {
    return keep(`Attempt ${n} already finished (${attemptRow})`, false);
  }
  if (n < job.attemptCount) {
    // History for an older attempt; the job itself has moved on.
    return keep(`Attempt ${job.attemptCount} is newer`, true);
  }
  if (isTerminal(job.status)) {
    // An attempt that was running when the job was cancelled still gets its result recorded.
    return keep(`Job is already ${job.status}`, n === job.attemptCount && attemptRow === 'RUNNING');
  }
  const to = target(event);
  // Every non-terminal status reaches every attempt outcome today; this guards future edits of the state machine.
  if (statusPath(job.status, to) === null) throw new Error(`No legal path from ${job.status} to ${to}`);
  return { status: to, attemptCount: Math.max(job.attemptCount, n), recordAttempt: true };
}
