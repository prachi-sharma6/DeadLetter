import { describe, expect, it } from 'vitest';
import { failureOutcome, planReport, statusPath, type ReportEvent, type ReportedJobState } from './reporting';
import { JOB_STATUSES, canTransition, isTerminal, type JobStatus } from './status';

const job = (status: JobStatus, attemptCount = 1): ReportedJobState => ({ status, attemptCount });
const started = (attempt: number): ReportEvent => ({ kind: 'started', attempt });
const succeeded = (attempt: number): ReportEvent => ({ kind: 'succeeded', attempt });
const failed = (attempt: number, willRetry = false, retryable?: boolean): ReportEvent => ({
  kind: 'failed',
  attempt,
  willRetry,
  retryable,
});

describe('statusPath', () => {
  it('is empty for the same status', () => expect(statusPath('QUEUED', 'QUEUED')).toEqual([]));
  it('finds direct and multi-step paths', () => {
    expect(statusPath('QUEUED', 'PROCESSING')).toEqual(['PROCESSING']);
    expect(statusPath('QUEUED', 'COMPLETED')).toEqual(['PROCESSING', 'COMPLETED']);
    expect(statusPath('FAILED', 'COMPLETED')).toEqual(['RETRYING', 'PROCESSING', 'COMPLETED']);
  });
  it('returns null when the target is unreachable', () => {
    expect(statusPath('COMPLETED', 'PROCESSING')).toBeNull();
    expect(statusPath('PROCESSING', 'QUEUED')).toBeNull();
  });
  it('only ever uses legal transitions', () => {
    for (const from of JOB_STATUSES) {
      for (const to of JOB_STATUSES) {
        const path = statusPath(from, to);
        if (!path) continue;
        let at = from;
        for (const step of path) {
          expect(canTransition(at, step)).toBe(true);
          at = step;
        }
      }
    }
  });
});

describe('failureOutcome', () => {
  it('maps the client decision to a status', () => {
    expect(failureOutcome({ willRetry: true })).toBe('RETRYING');
    expect(failureOutcome({ willRetry: true, retryable: false })).toBe('RETRYING');
    expect(failureOutcome({ willRetry: false, retryable: false })).toBe('FAILED');
    expect(failureOutcome({ willRetry: false })).toBe('DEAD_LETTER');
  });
});

describe('planReport: the normal lifecycle', () => {
  it('runs QUEUED → PROCESSING → RETRYING → PROCESSING → COMPLETED', () => {
    let s = job('QUEUED', 0);
    for (const [event, expected] of [
      [started(1), 'PROCESSING'],
      [failed(1, true), 'RETRYING'],
      [started(2), 'PROCESSING'],
      [succeeded(2), 'COMPLETED'],
    ] as const) {
      const out = planReport(s, event, event.kind === 'started' ? null : 'RUNNING');
      expect(out).toMatchObject({ status: expected, recordAttempt: true });
      expect(out.note).toBeUndefined();
      s = { status: out.status, attemptCount: out.attemptCount };
    }
    expect(s).toEqual({ status: 'COMPLETED', attemptCount: 2 });
  });

  it('ends in DEAD_LETTER when retries are exhausted and FAILED for permanent errors', () => {
    expect(planReport(job('PROCESSING', 3), failed(3), 'RUNNING').status).toBe('DEAD_LETTER');
    expect(planReport(job('PROCESSING', 1), failed(1, false, false), 'RUNNING').status).toBe('FAILED');
  });
});

describe('planReport: missing, late and repeated events', () => {
  it('accepts a success for a job whose start was never reported', () => {
    expect(planReport(job('QUEUED', 0), succeeded(1))).toEqual({
      status: 'COMPLETED',
      attemptCount: 1,
      recordAttempt: true,
    });
  });

  it('accepts a new attempt after the job was reported FAILED (retried by hand in the runtime)', () => {
    expect(planReport(job('FAILED', 1), started(2))).toMatchObject({ status: 'PROCESSING', attemptCount: 2 });
    expect(planReport(job('DEAD_LETTER', 3), succeeded(4))).toMatchObject({ status: 'COMPLETED', attemptCount: 4 });
  });

  it('records an older attempt without moving the job backwards', () => {
    expect(planReport(job('PROCESSING', 2), failed(1, true), 'RUNNING')).toEqual({
      status: 'PROCESSING',
      attemptCount: 2,
      recordAttempt: true,
      note: 'Attempt 2 is newer',
    });
    expect(planReport(job('RETRYING', 3), started(2))).toMatchObject({ status: 'RETRYING', recordAttempt: true });
  });

  it('ignores a start that arrives after its attempt finished', () => {
    expect(planReport(job('COMPLETED', 1), started(1), 'SUCCEEDED')).toEqual({
      status: 'COMPLETED',
      attemptCount: 1,
      recordAttempt: false,
      note: 'Attempt 1 already finished (SUCCEEDED)',
    });
  });

  it('never lets a contradictory result rewrite a finished attempt', () => {
    expect(planReport(job('RETRYING', 1), succeeded(1), 'FAILED')).toMatchObject({
      status: 'RETRYING',
      recordAttempt: false,
    });
    expect(planReport(job('COMPLETED', 1), failed(1), 'SUCCEEDED')).toMatchObject({
      status: 'COMPLETED',
      recordAttempt: false,
    });
  });

  it('treats a repeated start of the running attempt as harmless', () => {
    expect(planReport(job('PROCESSING', 1), started(1), 'RUNNING')).toEqual({
      status: 'PROCESSING',
      attemptCount: 1,
      recordAttempt: true,
    });
  });

  it('skips attempt numbers that were never reported', () => {
    expect(planReport(job('RETRYING', 1), started(3))).toMatchObject({ status: 'PROCESSING', attemptCount: 3 });
  });
});

describe('planReport: terminal jobs', () => {
  it.each(['COMPLETED', 'CANCELLED'] as const)('never reopens a %s job', (status) => {
    for (const e of [started(2), succeeded(2), failed(2, true)]) {
      expect(planReport(job(status, 1), e)).toEqual({
        status,
        attemptCount: 1,
        recordAttempt: false,
        note: `Job is already ${status}`,
      });
    }
  });

  it('still records the result of the attempt that was running when the job was cancelled', () => {
    expect(planReport(job('CANCELLED', 1), succeeded(1), 'RUNNING')).toMatchObject({
      status: 'CANCELLED',
      recordAttempt: true,
    });
  });
});

describe('planReport: cancellation', () => {
  it.each(JOB_STATUSES)('from %s', (status) => {
    const out = planReport(job(status), { kind: 'cancelled' });
    if (isTerminal(status)) expect(out).toMatchObject({ status, note: `Job is already ${status}` });
    else expect(out).toEqual({ status: 'CANCELLED', attemptCount: 1, recordAttempt: false });
  });
});

describe('planReport: every reachable outcome is a legal state-machine move', () => {
  const events = [started(2), succeeded(2), failed(2, true), failed(2), failed(2, false, false)];
  it.each(JOB_STATUSES.filter((s) => !isTerminal(s)))('from %s', (status) => {
    for (const e of events) {
      const out = planReport(job(status, 1), e);
      expect(statusPath(status, out.status)).not.toBeNull();
    }
  });
});
