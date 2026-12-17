import { DisabledMailer, providerMailer } from '@deadletter/core';
import { createDb } from '@deadletter/db';
import { createLogger, installCrashHandlers, installGracefulShutdown } from '@deadletter/runtime';
import { createErrorReporter } from '@deadletter/shared';
import { loadWorkerConfig } from './config';
import { startWorker } from './worker';

// Standalone worker process. See ./worker.ts for the worker itself.
const config = loadWorkerConfig();
const logger = createLogger({ service: 'worker', level: config.LOG_LEVEL, pretty: config.LOG_PRETTY });
const reporter = createErrorReporter({
  dsn: config.SENTRY_DSN,
  platform: 'node',
  service: 'worker',
  release: config.GIT_SHA,
  environment: config.NODE_ENV,
});
installCrashHandlers(logger, reporter);

const db = createDb({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX, caCert: config.DATABASE_CA_CERT });
const worker = await startWorker({
  db,
  redisUrl: config.REDIS_URL,
  logger,
  version: config.GIT_SHA,
  engine: {
    encryptionKey: config.APP_ENCRYPTION_KEY,
    webhookTimeoutMs: config.WEBHOOK_TIMEOUT_MS,
    allowPrivateNetworks: config.WEBHOOK_ALLOW_PRIVATE_NETWORKS,
    concurrency: config.WORKER_CONCURRENCY,
    mailer: providerMailer(config) ?? new DisabledMailer(),
    appOrigin: config.APP_ORIGIN,
    storageBudgetMb: config.STORAGE_BUDGET_MB,
    reportError: (err, context) => reporter.capture(err, context),
  },
});

installGracefulShutdown({
  logger,
  steps: [
    { name: 'worker', run: () => worker.stop() },
    { name: 'db', run: () => db.$disconnect() },
  ],
});
