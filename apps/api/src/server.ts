import { createServer } from 'node:http';
import { NonUtcSessionError, assertUtcSession, createDb } from '@deadletter/db';
import {
  closeRedis,
  createLogger,
  createRedis,
  installCrashHandlers,
  installGracefulShutdown,
  retryUntil,
} from '@deadletter/runtime';
import { parseEncryptionKey, pwnedPasswordCheck } from '@deadletter/core';
import { createErrorReporter } from '@deadletter/shared';
import { startWorker, type RunningWorker } from '@deadletter/worker';
import { createApp } from './app';
import { loadApiConfig } from './config';
import { createMailer } from './mailer';

const config = loadApiConfig();
const logger = createLogger({ service: 'api', level: config.LOG_LEVEL, pretty: config.LOG_PRETTY });
const reporter = createErrorReporter({
  dsn: config.SENTRY_DSN,
  platform: 'node',
  service: 'api',
  release: config.GIT_SHA,
  environment: config.NODE_ENV,
});
installCrashHandlers(logger, reporter);
if (reporter.enabled) logger.info('error tracking: Sentry');

const db = createDb({ url: config.DATABASE_URL, poolMax: config.DATABASE_POOL_MAX, caCert: config.DATABASE_CA_CERT });
const redis = createRedis({ url: config.REDIS_URL, name: 'api', logger, role: 'request' });
const identity = {
  db,
  mailer: createMailer(config, logger),
  appOrigin: config.APP_ORIGIN,
  encryptionKey: config.APP_ENCRYPTION_KEY ? parseEncryptionKey(config.APP_ENCRYPTION_KEY) : undefined,
  breachCheck:
    config.PASSWORD_BREACH_CHECK === 'on'
      ? pwnedPasswordCheck({
          onError: (err) => logger.warn({ err: (err as Error).message }, 'password breach check unavailable'),
        })
      : undefined,
  onEmailError: (err: unknown, purpose: string) => {
    logger.error({ err: (err as Error).message, purpose }, 'email delivery failed');
    reporter.capture(err, { purpose, what: 'email delivery failed' });
  },
};
const app = createApp({ config, logger, db, redis, identity, reporter });

const server = createServer(app);
server.requestTimeout = 30_000;
server.headersTimeout = 20_000;
server.keepAliveTimeout = 65_000; // longer than common proxy idle timeouts to avoid 502s on reused connections

// The HTTP server starts first and never waits for dependencies: if the database is briefly down at boot, the app stays
// up and reports "degraded" instead of crash-looping. Dependency-bound startup work runs in the background with retries.
server.listen(config.PORT, () =>
  logger.info({ port: config.PORT, version: config.GIT_SHA, worker: config.RUN_WORKER }, 'api listening'),
);

const startup = new AbortController();
let worker: RunningWorker | undefined;

void (async () => {
  try {
    // A wrong database time zone would silently corrupt every timestamp: that one is fatal (docs/adr/0010).
    await retryUntil(() => assertUtcSession(db), {
      logger,
      label: 'database time zone check',
      isFatal: (e) => e instanceof NonUtcSessionError,
      signal: startup.signal,
    });
    // Single-service hosts (e.g. Render Free) run the worker inside this process; see docs/adr/0009.
    if (config.RUN_WORKER) {
      worker = await retryUntil(
        () =>
          startWorker({
            db,
            redisUrl: config.REDIS_URL,
            logger,
            version: config.GIT_SHA,
            engine: {
              encryptionKey: config.APP_ENCRYPTION_KEY,
              webhookTimeoutMs: config.WEBHOOK_TIMEOUT_MS,
              allowPrivateNetworks: config.WEBHOOK_ALLOW_PRIVATE_NETWORKS,
              concurrency: config.WORKER_CONCURRENCY,
              mailer: identity.mailer,
              appOrigin: config.APP_ORIGIN,
              storageBudgetMb: config.STORAGE_BUDGET_MB,
              reportError: (err, context) => reporter.capture(err, context),
            },
          }),
        {
          logger,
          label: 'worker start',
          signal: startup.signal,
        },
      );
    }
  } catch (err) {
    logger.fatal({ err: (err as Error).message }, 'startup check failed; exiting');
    reporter.capture(err, { what: 'startup check failed' }, 'fatal');
    await reporter.flush();
    process.exit(1);
  }
})();

installGracefulShutdown({
  logger,
  steps: [
    { name: 'startup', run: () => startup.abort() },
    { name: 'http', run: () => new Promise<void>((resolve) => server.close(() => resolve())) },
    { name: 'worker', run: () => worker?.stop() },
    { name: 'redis', run: () => closeRedis(redis) },
    { name: 'db', run: () => db.$disconnect() },
  ],
});
