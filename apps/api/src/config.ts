import { z } from 'zod';
import {
  checkEmailEnv,
  checkEngineEnv,
  emailEnvShape,
  engineEnvShape,
  errorTrackingEnvShape,
  parseEnv,
  withBuildVersion,
} from '@deadletter/shared';

const bool = z.enum(['true', 'false']).transform((v) => v === 'true');

export const apiEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  LOG_PRETTY: bool.default(false),
  DATABASE_URL: z.url().refine((u) => /^postgres(ql)?:\/\//.test(u), 'must be a postgresql:// URL'),
  /** Connections per process. Free Postgres tiers allow few; API + worker together must stay under the limit. */
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(5),
  /** Ingestion requests processed at once; more wait briefly, then get 503 + Retry-After. Default: pool size - 2. */
  INGEST_CONCURRENCY: z.coerce.number().int().min(1).max(50).optional(),
  /** Optional PEM of the database provider's CA (Supabase); enables verified TLS. Public data, not a secret. */
  DATABASE_CA_CERT: z.string().includes('BEGIN CERTIFICATE', { message: 'must be a PEM certificate' }).optional(),
  REDIS_URL: z.url().refine((u) => /^rediss?:\/\//.test(u), 'must be a redis:// or rediss:// URL'),
  /** Public origin of the app, e.g. https://app.example.com. Used for CORS-free same-origin checks and links. */
  APP_ORIGIN: z.url(),
  /**
   * How to find the client IP behind reverse proxies (used for rate limits, sessions and audit):
   *  - `cloudflare`: trust private/internal addresses and Cloudflare's edge ranges, take the right-most address that is
   *    neither. Correct for Render (client → Cloudflare → Render 10.x → app), measured on the live service.
   *  - `private`: trust only private/internal addresses (10/8, 172.16/12, 192.168/16, loopback, link-local).
   *  - a number: trust exactly that many proxy hops. 0 = use the socket address (no proxy).
   * In every mode a client cannot spoof its IP: anything it sends in X-Forwarded-For lands left of its real address.
   */
  TRUST_PROXY: z
    .union([z.literal('private'), z.literal('cloudflare'), z.coerce.number().int().min(0).max(5)])
    .default(0),
  /** Directory of the built web app to serve; unset in development (Vite serves it). */
  WEB_DIST_DIR: z.string().optional(),
  /** Also run the background worker inside the API process (for single-service free hosts). */
  RUN_WORKER: bool.default(false),
  /** Email provider. Without a key, production reports email as "not configured" instead of pretending to send. */
  ...emailEnvShape,
  ...errorTrackingEnvShape,
  /** Sentry DSN for errors in the dashboard (browser); defaults to SENTRY_DSN. A DSN is public by design. */
  SENTRY_BROWSER_DSN: z.url().optional(),
  /** Public status page (e.g. UptimeRobot), linked from the landing page. */
  STATUS_PAGE_URL: z.url().optional(),
  /** Turn off only in tests that exercise many requests; production must keep rate limits on. */
  RATE_LIMITS: z.enum(['on', 'off']).default('on'),
  /** Git commit of the running build, reported by /api/health. */
  GIT_SHA: z.string().default('dev'),
  ...engineEnvShape,
});

export type ApiConfig = z.output<typeof apiEnvSchema>;

export function loadApiConfig(source: Record<string, string | undefined> = process.env): ApiConfig {
  const config = parseEnv(apiEnvSchema, withBuildVersion(source));
  checkEngineEnv(config);
  checkEmailEnv(config);
  return config;
}
