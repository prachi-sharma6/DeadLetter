import os from 'node:os';
import { DelayedError, Queue, Worker, type Job } from 'bullmq';
import { assertUtcSession, pingDb, type PrismaClient } from '@deadletter/db';
import { PLAN_LIMITS } from '@deadletter/shared';
import {
  ALERT_TOPIC,
  ATTEMPT_TOPIC,
  evaluatePeriodicAlerts,
  onJobFailed,
  onRecoveryComplete,
  type AlertDeps,
  type Mailer,
  BULK_TOPIC,
  expireCommands,
  parseEncryptionKey,
  pruneRetention,
  reconcileDispatches,
  recoverLostAttempts,
  runBulkChunk,
  runDispatchedAttempt,
  startChangePublisher,
  type AttemptMessage,
  type ExecutorDeps,
} from '@deadletter/core';
import {
  BULL_PREFIX,
  JOBS_QUEUE,
  WORKER_STALE_MS,
  WORKERS_KEY,
  closeRedis,
  createRedis,
  type Logger,
} from '@deadletter/runtime';
import { redisConcurrencyLimiter } from './concurrency';
import { startHeartbeat } from './heartbeat';
import { bullPublisher, startOutboxDispatcher } from './outbox-dispatcher';

/** Maintenance runs as BullMQ job schedulers on their own queue: each tick is executed by exactly one worker. */
export const MAINTENANCE_QUEUE = 'dl-maintenance';
export const MAINTENANCE_SCHEDULES = {
  reconcile: 30_000,
  commands: 15_000,
  retention: 60 * 60_000,
  alerts: 60_000,
} as const;

export interface EngineOptions {
  /** APP_ENCRYPTION_KEY (base64). Without it, push-mode attempts fail with WebhookNotConfigured. */
  encryptionKey?: string;
  webhookTimeoutMs?: number;
  allowPrivateNetworks?: boolean;
  /** Queue messages handled at once by this process. */
  concurrency?: number;
  /** Sends alert emails (Resend in production); without it email alerts are logged as NOT_CONFIGURED. */
  mailer?: Mailer;
  /** Public origin of the dashboard, for links in alerts. */
  appOrigin?: string;
  /** Database size budget in MB (STORAGE_BUDGET_MB); retention shortens as the database approaches it. */
  storageBudgetMb?: number;
  /** Reports unexpected errors (Sentry); see @deadletter/shared error-report. */
  reportError?: (err: unknown, context?: Record<string, string | number | boolean | undefined>) => void;
}

export interface WorkerDeps {
  db: PrismaClient;
  redisUrl: string;
  logger: Logger;
  version: string;
  engine?: EngineOptions;
}

export interface RunningWorker {
  workerId: string;
  /** Stop taking work, finish in-flight work, release the worker's own connections. Does not close `db`. */
  stop: () => Promise<void>;
}

/**
 * Start the background worker. Used by the standalone worker process (apps/worker/src/main.ts) and, on hosts that only
 * allow one service, inside the API process (RUN_WORKER=true). The worker owns its Redis connection because queue
 * connections must block and retry forever, unlike the API's fail-fast connection.
 *
 * It runs: the outbox dispatcher (Postgres → BullMQ), the attempt executor (push webhooks / pull commands), bulk
 * operations, leader-only maintenance (reconcile lost work, expire agent leases, retention) and a heartbeat.
 */
export async function startWorker({ db, redisUrl, logger, version, engine = {} }: WorkerDeps): Promise<RunningWorker> {
  const log = logger.child({ component: 'worker' });
  const workerId = `${os.hostname()}:${process.pid}`;
  // Check the database before opening any connection, so a failed (and retried) start never leaks Redis connections.
  await pingDb(db);
  await assertUtcSession(db);
  const redis = createRedis({ url: redisUrl, name: 'worker', logger: log, role: 'queue' });
  const webhookTimeoutMs = engine.webhookTimeoutMs ?? 30_000;

  const isWorkerAlive = async (id: string) => {
    const score = await redis.zscore(WORKERS_KEY, id);
    return score !== null && Number(score) > Date.now() - WORKER_STALE_MS;
  };
  const alertDeps: AlertDeps = {
    db,
    mailer: engine.mailer,
    encryptionKey: engine.encryptionKey ? parseEncryptionKey(engine.encryptionKey) : undefined,
    appOrigin: engine.appOrigin ?? 'http://localhost:5173',
    allowPrivateNetworks: engine.allowPrivateNetworks,
  };
  const exec: ExecutorDeps = {
    db,
    workerId,
    encryptionKey: engine.encryptionKey ? parseEncryptionKey(engine.encryptionKey) : undefined,
    webhookTimeoutMs,
    allowPrivateNetworks: engine.allowPrivateNetworks,
    isWorkerAlive,
    limiter: redisConcurrencyLimiter(redis),
  };
  if (!exec.encryptionKey) log.warn('APP_ENCRYPTION_KEY is not set: push-mode (webhook) attempts will fail');

  const connection = { connection: redis, prefix: BULL_PREFIX };
  const queue = new Queue(JOBS_QUEUE, connection);
  queue.on('error', (err) => log.warn({ err: err.message }, 'queue error'));

  const jobs = new Worker(
    JOBS_QUEUE,
    async (job: Job, token?: string) => {
      if (job.name === ATTEMPT_TOPIC) {
        const r = await runDispatchedAttempt(exec, job.data as AttemptMessage);
        log.debug({ ...(job.data as AttemptMessage), ...r }, 'attempt dispatch');
        if (r.outcome === 'postponed') {
          await job.moveToDelayed(Date.now() + r.delayMs, token);
          throw new DelayedError(); // tells BullMQ the job was rescheduled, not failed
        }
        return r;
      }
      if (job.name === BULK_TOPIC) return runBulkChunk(db, (job.data as { bulkId: string }).bulkId);
      if (job.name === ALERT_TOPIC) {
        const m = job.data as { kind: string; projectId: string; jobId?: string; status?: string; bulkId?: string };
        if (m.kind === 'job.failed')
          return onJobFailed(alertDeps, m as { projectId: string; jobId: string; status: string });
        if (m.kind === 'recovery.complete')
          return onRecoveryComplete(alertDeps, m as { projectId: string; bulkId: string });
        return null;
      }
      log.warn({ name: job.name }, 'unknown job type; ignored');
      return null;
    },
    {
      ...connection,
      concurrency: engine.concurrency ?? 5,
      // A webhook may take up to its timeout; the lock must outlive it so BullMQ does not think the job stalled.
      lockDuration: webhookTimeoutMs + 30_000,
      maxStalledCount: 1,
    },
  );
  jobs.on('failed', (job, err) => {
    log.error({ jobName: job?.name, err: err.message }, 'queue job failed');
    engine.reportError?.(err, { jobName: job?.name, what: 'queue job failed' });
  });
  jobs.on('error', (err) => log.warn({ err: err.message }, 'jobs worker error'));

  const maintenanceQueue = new Queue(MAINTENANCE_QUEUE, connection);
  maintenanceQueue.on('error', (err) => log.warn({ err: err.message }, 'maintenance queue error'));
  for (const [name, every] of Object.entries(MAINTENANCE_SCHEDULES)) {
    await maintenanceQueue.upsertJobScheduler(
      name,
      { every },
      { name, opts: { removeOnComplete: 50, removeOnFail: 50 } },
    );
  }
  const maintenance = new Worker(
    MAINTENANCE_QUEUE,
    async (job: Job) => {
      if (job.name === 'reconcile') {
        const redispatched = await reconcileDispatches(db);
        const recovered = await recoverLostAttempts(db, { isWorkerAlive, webhookTimeoutMs });
        if (redispatched || recovered) log.info({ redispatched, recovered }, 'reconciled lost work');
        return { redispatched, recovered };
      }
      if (job.name === 'commands') return expireCommands(db);
      if (job.name === 'alerts') {
        const fired = await evaluatePeriodicAlerts(alertDeps);
        if (fired) log.info({ fired }, 'alerts fired');
        return { fired };
      }
      if (job.name === 'retention') {
        const r = await pruneRetention(db, new Date(), { storageBudgetMb: engine.storageBudgetMb });
        if (r.retentionDays < PLAN_LIMITS.FREE.retentionDays) {
          log.warn(r, 'database near its size budget: finished jobs are kept for a shorter time');
        } else log.info(r, 'retention');
        return r;
      }
      return null;
    },
    { ...connection, concurrency: 1 },
  );
  maintenance.on('error', (err) => log.warn({ err: err.message }, 'maintenance worker error'));

  const stopPublisher = startChangePublisher(redis); // live dashboard updates from worker-side changes
  const dispatcher = startOutboxDispatcher({
    db,
    publisher: bullPublisher(queue),
    logger: log,
    onError: (err) => engine.reportError?.(err, { what: 'outbox dispatch failed' }),
  });
  const heartbeat = startHeartbeat({ redis, workerId, logger: log });
  log.info({ workerId, version, concurrency: engine.concurrency ?? 5 }, 'worker started');

  return {
    workerId,
    async stop() {
      // Graceful drain: stop taking new work and let in-flight attempts finish (or hit their timeout).
      await Promise.all([jobs.close(), maintenance.close()]);
      await dispatcher.stop();
      stopPublisher();
      await heartbeat.stop();
      await Promise.all([queue.close(), maintenanceQueue.close()]);
      await closeRedis(redis);
      log.info({ workerId }, 'worker stopped');
    },
  };
}
