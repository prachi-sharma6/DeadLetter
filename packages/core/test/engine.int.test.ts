import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import type { Project } from '@deadletter/db';
import {
  ackCommand,
  cancelBulkOperation,
  cancelJob,
  cancelPendingRetry,
  createBulkOperation,
  createPolicy,
  expireCommands,
  getBulkOperation,
  ingestEvent,
  leaseCommands,
  effectiveRetentionDays,
  pruneRetention,
  reconcileDispatches,
  recoverLostAttempts,
  replayJob,
  retryConfigFor,
  retryJob,
  runBulkChunk,
  runDispatchedAttempt,
  submitManagedJob,
  updatePolicy,
  verifyWebhookSignature,
  type IngestContext,
  type RecoveryScope,
} from '../src';
import {
  actor,
  configurePush,
  engineProject,
  execDeps,
  failedJob,
  pendingDispatches,
  runPending,
  webhookServer,
} from './engine-fixtures';
import { resetDb, testDb } from './fixtures';

const db = testDb();
afterAll(() => db.$disconnect());

let scope: RecoveryScope;
let ctx: IngestContext;
let project: Project;
const access = () =>
  ({ project: scope.project, org: { ...scope.org, name: 'Org', slug: 'org' }, role: 'OWNER' }) as never;

beforeEach(async () => {
  await resetDb(db);
  ({ scope, ctx, project } = await engineProject(db));
});

/** What an agent does with a leased command: report the attempt, then acknowledge. */
async function agentRuns(outcome: 'ok' | 'fail', errorType = 'Boom') {
  const [cmd] = await leaseCommands(db, project.id, 'agent-1', 1);
  expect(cmd).toBeDefined();
  const ref = { id: cmd!.job.externalId, queue: cmd!.job.queue, name: cmd!.job.name };
  await ingestEvent(db, ctx, {
    id: `${cmd!.eventIdPrefix}.started`,
    type: 'job.started',
    job: ref,
    attempt: cmd!.attempt,
  });
  await ingestEvent(
    db,
    ctx,
    outcome === 'ok'
      ? { id: `${cmd!.eventIdPrefix}.succeeded`, type: 'job.succeeded', job: ref, attempt: cmd!.attempt }
      : {
          id: `${cmd!.eventIdPrefix}.failed`,
          type: 'job.failed',
          job: ref,
          attempt: cmd!.attempt,
          willRetry: true, // ignored: DeadLetter owns this attempt, the policy decides
          error: { type: errorType, message: 'nope' },
        },
  );
  await ackCommand(db, project.id, cmd!.id, 'agent-1', { status: 'done' });
  return cmd!;
}

describe('retry policies', () => {
  it('keeps revisions, detects concurrent edits and resolves by precedence', async () => {
    const general = await createPolicy(db, actor as never, access(), {
      name: 'general',
      queueName: null,
      jobType: null,
      maxAttempts: 2,
      initialDelayMs: 0,
      maxDelayMs: 0,
      backoff: 'FIXED',
      jitter: 'NONE',
      retryableErrors: [],
      nonRetryableErrors: [],
      priority: 0,
      enabled: true,
    });
    await createPolicy(db, actor as never, access(), {
      name: 'emails',
      queueName: 'emails',
      jobType: null,
      maxAttempts: 7,
      initialDelayMs: 10,
      maxDelayMs: 100,
      backoff: 'EXPONENTIAL',
      jitter: 'NONE',
      retryableErrors: [],
      nonRetryableErrors: ['ValidationError'],
      priority: 0,
      enabled: true,
    });
    expect((await retryConfigFor(db, project.id, { queueName: 'emails', type: 'x' })).policyName).toBe('emails');
    expect((await retryConfigFor(db, project.id, { queueName: 'other', type: 'x' })).policyName).toBe('general');

    const v2 = await updatePolicy(db, actor as never, access(), general.id, { maxAttempts: 4 }, 1);
    expect(v2.version).toBe(2);
    await expect(updatePolicy(db, actor as never, access(), general.id, { maxAttempts: 5 }, 1)).rejects.toThrow(
      /changed by another request/,
    );
    const revisions = await db.retryPolicyRevision.findMany({ where: { policyId: general.id } });
    expect(revisions.map((r) => [r.version, r.action])).toEqual([
      [1, 'created'],
      [2, 'updated'],
    ]);
  });

  it('falls back to the documented default', async () => {
    expect(await retryConfigFor(db, project.id, { queueName: 'q', type: 't' })).toMatchObject({
      policyId: null,
      policyName: 'default',
      config: { maxAttempts: 3 },
    });
  });
});

describe('manual retry (pull mode)', () => {
  it('dispatches one more attempt to the agent and completes the job', async () => {
    const job = await failedJob(db, ctx, { attempts: 3 });
    expect(job.status).toBe('DEAD_LETTER');
    const r = await retryJob(db, actor, scope, job.id, { idempotencyKey: 'click-1', note: 'SMTP fixed' });
    expect(r).toMatchObject({
      replayed: false,
      job: { status: 'RETRYING' },
      operation: { kind: 'RETRY', attemptNumber: 4 },
    });

    expect(await runPending(execDeps(db))).toEqual([{ outcome: 'command-created' }]);
    const cmd = await agentRuns('ok');
    expect(cmd).toMatchObject({ attempt: 4, trigger: 'MANUAL_RETRY', payload: { to: 'a@example.com' } });

    const done = await db.job.findUniqueOrThrow({ where: { id: job.id }, include: { attempts: true } });
    expect(done).toMatchObject({ status: 'COMPLETED', attemptCount: 4, dispatchedAttempt: null });
    expect(done.attempts.find((a) => a.attemptNumber === 4)).toMatchObject({
      trigger: 'MANUAL_RETRY',
      status: 'SUCCEEDED',
      recoveryOpId: r.operation.id,
    });
    expect(await db.recoveryOperation.findUniqueOrThrow({ where: { id: r.operation.id } })).toMatchObject({
      status: 'SUCCEEDED',
    });
    expect((await db.agentCommand.findFirstOrThrow()).status).toBe('DONE');
  });

  it('collapses double-clicks: same key returns the same operation, and a second retry is refused', async () => {
    const job = await failedJob(db, ctx);
    const [a, b] = await Promise.all([
      retryJob(db, actor, scope, job.id, { idempotencyKey: 'k' }),
      retryJob(db, actor, scope, job.id, { idempotencyKey: 'k' }),
    ]);
    expect(a.operation.id).toBe(b.operation.id);
    expect([a.replayed, b.replayed].sort()).toEqual([false, true]);
    await expect(retryJob(db, actor, scope, job.id)).rejects.toThrow(/already running or scheduled/);
    expect(await db.recoveryOperation.count()).toBe(1);
    expect(await pendingDispatches(db)).toHaveLength(1);
  });

  it('refuses retrying completed or running jobs, and reusing a key for another job', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id, { idempotencyKey: 'same' });
    const other = await failedJob(db, ctx);
    await expect(retryJob(db, actor, scope, other.id, { idempotencyKey: 'same' })).rejects.toThrow(/Idempotency-Key/);
    await expect(retryJob(db, actor, scope, '00000000-0000-7000-8000-000000000000')).rejects.toThrow('Job not found');
  });
});

describe('the retry policy decides owned attempts', () => {
  beforeEach(async () => {
    await createPolicy(db, actor as never, access(), {
      name: 'two tries',
      queueName: null,
      jobType: null,
      maxAttempts: 2,
      initialDelayMs: 0,
      maxDelayMs: 0,
      backoff: 'FIXED',
      jitter: 'NONE',
      retryableErrors: [],
      nonRetryableErrors: ['ValidationError'],
      priority: 0,
      enabled: true,
    });
  });

  it('retries automatically within the budget, then dead-letters', async () => {
    const job = await failedJob(db, ctx);
    const r = await retryJob(db, actor, scope, job.id);
    await runPending(execDeps(db));
    await agentRuns('fail');
    let row = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({
      status: 'RETRYING',
      dispatchedAttempt: 3,
      dispatchTrigger: 'AUTO_RETRY',
      runStartAttempt: 2,
    });
    const event = await db.jobEvent.findFirstOrThrow({
      where: { jobId: job.id, attemptNumber: 2, type: 'job.failed' },
    });
    expect(event.data).toMatchObject({ retryDecision: { policy: 'two tries', reason: 'Attempt 2/2' } });

    await runPending(execDeps(db));
    await agentRuns('fail');
    row = await db.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: 'DEAD_LETTER', dispatchedAttempt: null, attemptCount: 3 });
    expect((await db.recoveryOperation.findUniqueOrThrow({ where: { id: r.operation.id } })).status).toBe('FAILED');
  });

  it('fails at once for non-retryable errors', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    await runPending(execDeps(db));
    await agentRuns('fail', 'ValidationError');
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('FAILED');
  });
});

describe('cancel', () => {
  it('cancels a pending retry: the job returns to FAILED and the queued command is withdrawn', async () => {
    const job = await failedJob(db, ctx);
    const r = await retryJob(db, actor, scope, job.id);
    await runPending(execDeps(db));
    await cancelPendingRetry(db, actor, scope, job.id);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: 'FAILED',
      dispatchedAttempt: null,
    });
    expect((await db.agentCommand.findFirstOrThrow()).status).toBe('CANCELLED');
    expect((await db.recoveryOperation.findUniqueOrThrow({ where: { id: r.operation.id } })).status).toBe('CANCELLED');
    expect(await leaseCommands(db, project.id, 'agent', 5)).toEqual([]);
  });

  it('refuses to cancel a retry scheduled by the customer’s own runtime', async () => {
    const ref = { id: 'reported', queue: 'q', name: 'n' };
    await ingestEvent(db, ctx, {
      type: 'job.failed',
      job: ref,
      attempt: 1,
      willRetry: true,
      error: { type: 'E', message: '' },
    });
    const job = await db.job.findFirstOrThrow({ where: { externalId: 'reported' } });
    await expect(cancelPendingRetry(db, actor, scope, job.id)).rejects.toThrow(/your own job runner/);
  });

  it('cancels a job; a late result does not reopen it and stale dispatches are skipped', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    const msgs = await pendingDispatches(db);
    await cancelJob(db, actor, scope, job.id, { reason: 'customer deleted' });
    expect(await runDispatchedAttempt(execDeps(db), msgs[0]!)).toEqual({
      outcome: 'skipped',
      reason: 'stale: the job moved on',
    });
    await expect(cancelJob(db, actor, scope, job.id)).rejects.toThrow(/already CANCELLED/);
  });
});

describe('replay', () => {
  it('runs a finished job again as a new MANAGED job, leaving the original untouched', async () => {
    const job = await failedJob(db, ctx, { payload: { orderId: 7 } });
    const r = await replayJob(db, actor, scope, job.id, { idempotencyKey: 'rp' });
    const copy = await db.job.findUniqueOrThrow({
      where: { id: r.operation.resultJobId! },
      include: { payload: true },
    });
    expect(copy).toMatchObject({ mode: 'MANAGED', status: 'QUEUED', replayOfId: job.id, dispatchTrigger: 'REPLAY' });
    expect(copy.externalId).toMatch(new RegExp(`^${job.externalId}:replay:`));
    expect(copy.payload?.data).toEqual({ orderId: 7 });
    expect((await db.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('DEAD_LETTER');
    // Idempotent.
    expect((await replayJob(db, actor, scope, job.id, { idempotencyKey: 'rp' })).replayed).toBe(true);
    expect(await db.job.count()).toBe(2);

    await runPending(execDeps(db));
    expect((await agentRuns('ok')).trigger).toBe('REPLAY');
    expect((await db.job.findUniqueOrThrow({ where: { id: copy.id } })).status).toBe('COMPLETED');
  });

  it('guards completed jobs: allowed per project and acknowledged per request', async () => {
    const ref = { id: 'done-job', queue: 'q', name: 'n' };
    await ingestEvent(db, ctx, { type: 'job.enqueued', job: ref, payload: { a: 1 } });
    await ingestEvent(db, ctx, { type: 'job.succeeded', job: ref, attempt: 1 });
    const job = await db.job.findFirstOrThrow({ where: { externalId: 'done-job' } });
    await expect(replayJob(db, actor, scope, job.id)).rejects.toThrow(/turned off for this project/);
    scope.project = await db.project.update({ where: { id: project.id }, data: { replayCompletedAllowed: true } });
    await expect(replayJob(db, actor, scope, job.id)).rejects.toThrow(/acknowledgeCompleted/);
    expect((await replayJob(db, actor, scope, job.id, { acknowledgeCompleted: true })).job.status).toBe('QUEUED');
  });

  it('checks the shape of an override payload and requires one when the original was redacted', async () => {
    const job = await failedJob(db, ctx, { payload: { to: 'a@x.io', password: 'p' } });
    await expect(replayJob(db, actor, scope, job.id)).rejects.toThrow(/redacted fields/);
    await expect(replayJob(db, actor, scope, job.id, { payload: { to: 1 } })).rejects.toThrow(
      /"to" is number, was string; missing "password"/,
    );
    const ok = await replayJob(db, actor, scope, job.id, { payload: { to: 'b@x.io', password: 'new' } });
    const copy = await db.jobPayload.findUniqueOrThrow({ where: { jobId: ok.operation.resultJobId! } });
    expect(copy.data).toEqual({ to: 'b@x.io', password: '[REDACTED]' }); // stored redacted like everything else
    expect((await replayJob(db, actor, scope, job.id, { payload: [1], allowShapeChange: true })).job.status).toBe(
      'QUEUED',
    );
  });

  it('refuses jobs that have not finished', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    await expect(replayJob(db, actor, scope, job.id)).rejects.toThrow(/Only finished jobs/);
  });
});

describe('managed jobs (POST /v1/jobs)', () => {
  it('creates the job, dispatches attempt 1 and is idempotent on its id', async () => {
    const r = await submitManagedJob(db, actor, scope, {
      id: 'm-1',
      queue: 'reports',
      name: 'build',
      payload: { x: 1 },
    });
    expect(r).toMatchObject({ created: true, job: { status: 'QUEUED' } });
    expect(
      await submitManagedJob(db, actor, scope, { id: 'm-1', queue: 'reports', name: 'build', payload: { x: 1 } }),
    ).toMatchObject({
      created: false,
    });
    await expect(
      submitManagedJob(db, actor, scope, { id: 'm-1', queue: 'reports', name: 'build', payload: { x: 2 } }),
    ).rejects.toThrow(/different payload/);
    await runPending(execDeps(db));
    expect((await agentRuns('ok')).trigger).toBe('INITIAL');
    expect((await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).status).toBe('COMPLETED');
  });

  it('needs a configured executor in push mode', async () => {
    scope.project = await db.project.update({ where: { id: project.id }, data: { recoveryMode: 'PUSH' } });
    await expect(submitManagedJob(db, actor, scope, { id: 'm', queue: 'q', name: 'n' })).rejects.toThrow(/webhook URL/);
  });
});

describe('bulk operations', () => {
  it('retries every job matching a filter in chunks, skipping ineligible ones, with progress', async () => {
    const failed = await Promise.all([1, 2, 3, 4, 5].map(() => failedJob(db, ctx)));
    const done = { id: 'ok-job', queue: 'emails', name: 'send-welcome' };
    await ingestEvent(db, ctx, { type: 'job.succeeded', job: done, attempt: 1 });
    const bulk = await createBulkOperation(db, actor, scope, { kind: 'RETRY', filter: { queue: 'emails' } });
    expect(bulk).toMatchObject({ total: 6, status: 'PENDING' });
    let more = true;
    while (more) ({ more } = await runBulkChunk(db, bulk.id, 4));
    expect(await getBulkOperation(db, project.id, bulk.id)).toMatchObject({
      status: 'SUCCEEDED',
      processed: 6,
      succeeded: 5,
      skipped: 1,
      percent: 100,
    });
    const rows = await db.job.findMany({ where: { id: { in: failed.map((j) => j.id) } } });
    expect(rows.every((j) => j.status === 'RETRYING')).toBe(true);
    // Running a chunk again (redelivery) changes nothing.
    await runBulkChunk(db, bulk.id);
    expect(await db.recoveryOperation.count({ where: { bulkId: bulk.id } })).toBe(5);
  });

  it('can be cancelled between chunks', async () => {
    await Promise.all([1, 2, 3].map(() => failedJob(db, ctx)));
    const bulk = await createBulkOperation(db, actor, scope, { kind: 'CANCEL', filter: { status: ['DEAD_LETTER'] } });
    await runBulkChunk(db, bulk.id, 1);
    await cancelBulkOperation(db, project.id, bulk.id);
    expect(await runBulkChunk(db, bulk.id, 1)).toEqual({ more: false });
    expect(await getBulkOperation(db, project.id, bulk.id)).toMatchObject({ status: 'CANCELLED', processed: 1 });
    expect(await db.job.count({ where: { status: 'CANCELLED' } })).toBe(1);
  });
});

describe('push executor (webhook)', () => {
  it('delivers a signed request and records the result', async () => {
    const hook = await webhookServer(() => ({ status: 200, body: '{"sent":true}' }));
    try {
      scope.project = await configurePush(db, project.id, hook.url);
      const r = await submitManagedJob(db, actor, scope, { id: 'p-1', queue: 'q', name: 'n', payload: { a: 1 } });
      expect(await runPending(execDeps(db))).toEqual([{ outcome: 'executed', ok: true }]);
      const d = hook.deliveries[0]!;
      expect(
        verifyWebhookSignature(
          'whsec_test',
          String(d.headers['x-deadletter-signature']),
          Number(d.headers['x-deadletter-timestamp']),
          d.body,
        ),
      ).toBe(true);
      expect(JSON.parse(d.body)).toMatchObject({ type: 'job.run', attempt: 1, trigger: 'INITIAL', payload: { a: 1 } });
      expect(d.headers['idempotency-key']).toBe(`${r.job.id}:1`);
      const job = await db.job.findUniqueOrThrow({ where: { id: r.job.id }, include: { payload: true } });
      expect(job.status).toBe('COMPLETED');
      expect(job.payload?.result).toEqual({ sent: true });
    } finally {
      await hook.close();
    }
  });

  it('retries 5xx and timeouts per policy, and fails 4xx for good', async () => {
    let calls = 0;
    const hook = await webhookServer(() =>
      ++calls === 1 ? { status: 503 } : { status: 422, body: '{"error":"bad"}' },
    );
    try {
      scope.project = await configurePush(db, project.id, hook.url);
      const r = await submitManagedJob(db, actor, scope, { id: 'p-2', queue: 'q', name: 'n' });
      await runPending(execDeps(db));
      expect((await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).status).toBe('RETRYING');
      await runPending(execDeps(db));
      const job = await db.job.findUniqueOrThrow({ where: { id: r.job.id } });
      expect(job).toMatchObject({ status: 'FAILED', lastErrorType: 'HttpError' });
      expect(job.lastErrorMessage).toContain('Webhook responded 422');
    } finally {
      await hook.close();
    }
    const slow = await webhookServer(() => ({ status: 200, delayMs: 1_500 }));
    try {
      scope.project = await configurePush(db, project.id, slow.url);
      const r = await submitManagedJob(db, actor, scope, { id: 'p-3', queue: 'q', name: 'n' });
      await runPending(execDeps(db, { webhookTimeoutMs: 1_000 }));
      expect(await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).toMatchObject({
        status: 'RETRYING',
        lastErrorType: 'TimeoutError',
      });
    } finally {
      await slow.close();
    }
  });

  it('refuses private addresses unless explicitly allowed (SSRF)', async () => {
    const hook = await webhookServer(() => ({ status: 200 }));
    try {
      scope.project = await configurePush(db, project.id, hook.url);
      const r = await submitManagedJob(db, actor, scope, { id: 'p-4', queue: 'q', name: 'n' });
      await runPending(execDeps(db, { allowPrivateNetworks: false }));
      expect(hook.deliveries).toHaveLength(0);
      expect(await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).toMatchObject({
        status: 'FAILED',
        lastErrorType: 'WebhookBlocked',
      });
    } finally {
      await hook.close();
    }
  });

  it('executes an attempt once even when workers race for the same message', async () => {
    const hook = await webhookServer(() => ({ status: 200, delayMs: 200 }));
    try {
      scope.project = await configurePush(db, project.id, hook.url);
      await submitManagedJob(db, actor, scope, { id: 'p-5', queue: 'q', name: 'n' });
      const [msg] = await pendingDispatches(db);
      const outcomes = await Promise.all(
        [1, 2, 3, 4].map((i) =>
          runDispatchedAttempt(execDeps(db, { workerId: `w${i}`, isWorkerAlive: () => Promise.resolve(true) }), msg!),
        ),
      );
      expect(hook.deliveries).toHaveLength(1);
      expect(outcomes.filter((o) => o.outcome === 'executed')).toHaveLength(1);
    } finally {
      await hook.close();
    }
  });

  it('recovers an attempt whose worker crashed mid-delivery', async () => {
    const hook = await webhookServer(() => ({ status: 200 }));
    try {
      scope.project = await configurePush(db, project.id, hook.url);
      const r = await submitManagedJob(db, actor, scope, { id: 'p-6', queue: 'q', name: 'n' });
      const [msg] = await pendingDispatches(db);
      // Simulate a worker that recorded the start and then died.
      await ingestEvent(
        db,
        { ...ctx, actor: 'worker:dead' },
        {
          id: `dl.${r.job.id}.1.started`,
          type: 'job.started',
          job: { id: 'p-6', queue: 'q', name: 'n' },
          attempt: 1,
          workerId: 'dead-worker',
        },
      );
      // While its worker is alive, nobody steals the attempt.
      const alive = execDeps(db, { isWorkerAlive: () => Promise.resolve(true) });
      expect(await runDispatchedAttempt(alive, msg!)).toMatchObject({ outcome: 'skipped' });
      // Its queue message is redelivered after the crash: the attempt is failed as WorkerLost and retried.
      expect(await runDispatchedAttempt(execDeps(db), msg!)).toEqual({ outcome: 'recovered' });
      expect(await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).toMatchObject({
        status: 'RETRYING',
        lastErrorType: 'WorkerLost',
        dispatchedAttempt: 2,
      });
      await runPending(execDeps(db));
      expect((await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).status).toBe('COMPLETED');
    } finally {
      await hook.close();
    }
  });
});

describe('pull agents that disconnect', () => {
  it('returns an expired lease to the queue, then gives up after repeated losses', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    await runPending(execDeps(db));
    for (let i = 1; i <= 3; i++) {
      const [cmd] = await leaseCommands(db, project.id, `agent-${i}`, 1);
      expect(cmd).toBeDefined();
      await db.agentCommand.update({ where: { id: cmd!.id }, data: { leaseUntil: new Date(Date.now() - 1) } });
      const r = await expireCommands(db);
      expect(r).toEqual(i < 3 ? { requeued: 1, expired: 0 } : { requeued: 0, expired: 1 });
    }
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: 'RETRYING', // AgentLost is retryable: the default policy schedules another attempt
      lastErrorType: 'AgentLost',
      dispatchedAttempt: 3,
    });
  });

  it('fails the attempt for good when no agent shows up in time', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    await runPending(execDeps(db));
    await db.agentCommand.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
    await expireCommands(db);
    expect(await db.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({
      status: 'FAILED',
      lastErrorType: 'NoAgent',
    });
  });

  it('stops a lease from being renewed by an agent that lost it', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    await runPending(execDeps(db));
    const [cmd] = await leaseCommands(db, project.id, 'agent-a', 1);
    expect((await ackCommand(db, project.id, cmd!.id, 'agent-a', { status: 'running' })).status).toBe('LEASED');
    await expect(ackCommand(db, project.id, cmd!.id, 'agent-b', { status: 'running' })).rejects.toThrow(
      /no longer leased/,
    );
  });

  it('marks a command acknowledged without a result as failed, and a permanent failure as FAILED', async () => {
    const a = await failedJob(db, ctx);
    await retryJob(db, actor, scope, a.id);
    await runPending(execDeps(db));
    const [cmd] = await leaseCommands(db, project.id, 'x', 1);
    await ackCommand(db, project.id, cmd!.id, 'x', { status: 'done' });
    expect((await db.job.findUniqueOrThrow({ where: { id: a.id } })).lastErrorType).toBe('AgentNoResult');

    const b = await failedJob(db, ctx);
    await retryJob(db, actor, scope, b.id);
    await runPending(execDeps(db), b.id);
    const [cmd2] = (await leaseCommands(db, project.id, 'y', 5)).filter((c) => c.job.id === b.id);
    await ackCommand(db, project.id, cmd2!.id, 'y', {
      status: 'failed',
      permanent: true,
      error: { type: 'NoHandler', message: 'none' },
    });
    expect(await db.job.findUniqueOrThrow({ where: { id: b.id } })).toMatchObject({
      status: 'FAILED',
      lastErrorType: 'NoHandler',
    });
  });
});

describe('maintenance', () => {
  it('re-dispatches attempts whose queue message was lost (e.g. Redis flushed)', async () => {
    const job = await failedJob(db, ctx);
    await retryJob(db, actor, scope, job.id);
    await pendingDispatches(db); // published to Redis… and then Redis lost it
    const later = new Date(Date.now() + 120_000);
    expect(await reconcileDispatches(db, later)).toBe(1);
    expect(await reconcileDispatches(db, later)).toBe(0); // its new message is pending now
    await runPending(execDeps(db));
    expect(await db.agentCommand.count()).toBe(1);
    expect(await reconcileDispatches(db, new Date(Date.now() + 240_000))).toBe(0); // waiting for an agent is fine
  });

  it('fails push attempts left running by a dead worker', async () => {
    scope.project = await configurePush(db, project.id, 'http://127.0.0.1:9/hook');
    const r = await submitManagedJob(db, actor, scope, { id: 'lost', queue: 'q', name: 'n' });
    await pendingDispatches(db);
    await ingestEvent(db, ctx, {
      id: `dl.${r.job.id}.1.started`,
      type: 'job.started',
      job: { id: 'lost', queue: 'q', name: 'n' },
      attempt: 1,
      workerId: 'gone',
      timestamp: new Date(Date.now() - 5 * 60_000).toISOString(),
    });
    expect(
      await recoverLostAttempts(db, { isWorkerAlive: () => Promise.resolve(false), webhookTimeoutMs: 1_000 }),
    ).toBe(1);
    expect((await db.job.findUniqueOrThrow({ where: { id: r.job.id } })).lastErrorType).toBe('WorkerLost');
  });

  it('postpones dispatches of a paused queue', async () => {
    const job = await failedJob(db, ctx);
    await db.queue.updateMany({ where: { projectId: project.id, name: 'emails' }, data: { paused: true } });
    await retryJob(db, actor, scope, job.id);
    expect(await runPending(execDeps(db))).toEqual([{ outcome: 'postponed', delayMs: 5_000, reason: 'queue paused' }]);
  });

  it('deletes finished jobs after the retention period and keeps recent and active ones', async () => {
    const old = await failedJob(db, ctx);
    const recent = await failedJob(db, ctx);
    const active = await failedJob(db, ctx);
    await retryJob(db, actor, scope, active.id);
    await db.$executeRaw`UPDATE "Job" SET "updatedAt" = now() - interval '8 days' WHERE "id" IN (${old.id}::uuid, ${active.id}::uuid)`;
    const r = await pruneRetention(db);
    expect(r.jobs).toBe(1);
    const left = (await db.job.findMany({ select: { id: true } })).map((j) => j.id);
    expect(left.sort()).toEqual([recent.id, active.id].sort());
    expect(r).toMatchObject({ retentionDays: 7, budgetMb: 500 });
  });

  it('keeps finished jobs for less time when the database nears its size budget, never deleting active ones', async () => {
    const twoDaysOld = await failedJob(db, ctx);
    const active = await failedJob(db, ctx);
    await retryJob(db, actor, scope, active.id);
    await db.$executeRaw`UPDATE "Job" SET "updatedAt" = now() - interval '2 days' WHERE "id" IN (${twoDaysOld.id}::uuid, ${active.id}::uuid)`;

    // Plenty of room: the 7-day plan period applies.
    expect(await pruneRetention(db)).toMatchObject({ jobs: 0, retentionDays: 7 });
    // A budget the test database already exceeds: finished jobs older than a day go, active ones stay.
    const tight = await pruneRetention(db, new Date(), { storageBudgetMb: 1 });
    expect(tight).toMatchObject({ jobs: 1, retentionDays: 1 });
    expect((await db.job.findMany({ select: { id: true } })).map((j) => j.id)).toEqual([active.id]);
  });

  it('chooses the retention period from how full the database is', () => {
    const mb = 1024 * 1024;
    expect(effectiveRetentionDays(100 * mb, 500 * mb, 7)).toBe(7);
    expect(effectiveRetentionDays(374 * mb, 500 * mb, 7)).toBe(7);
    expect(effectiveRetentionDays(375 * mb, 500 * mb, 7)).toBe(3);
    expect(effectiveRetentionDays(450 * mb, 500 * mb, 7)).toBe(1);
    expect(effectiveRetentionDays(600 * mb, 500 * mb, 7)).toBe(1);
  });

  it('prunes old audit entries, usage counters and stale invitations', async () => {
    const day = 86_400_000;
    const now = Date.now();
    await db.auditLog.createMany({
      data: [
        { orgId: project.orgId, actor: 'user:a', action: 'old', createdAt: new Date(now - 400 * day) },
        { orgId: project.orgId, actor: 'user:a', action: 'recent', createdAt: new Date(now - 10 * day) },
      ],
    });
    await db.usageCounter.createMany({
      data: [
        { projectId: project.id, day: new Date(now - 100 * day), jobsCreated: 1 },
        { projectId: project.id, day: new Date(now - 5 * day), jobsCreated: 1 },
      ],
    });
    const r = await pruneRetention(db);
    expect(r).toMatchObject({ auditLogs: 1, usageCounters: 1 });
    expect((await db.auditLog.findMany({ select: { action: true } })).map((a) => a.action)).toContain('recent');
    expect(await db.usageCounter.count({ where: { projectId: project.id } })).toBeGreaterThanOrEqual(1);
  });
});
