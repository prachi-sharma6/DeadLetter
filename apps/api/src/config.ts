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
  /**
   * "Sign in with Google" (OAuth client of type "Web application" in Google Cloud, see docs/deploy/google-sign-in.md).
   * Both or neither; without them the Google buttons are hidden. The redirect URI is APP_ORIGIN/api/auth/google/callback.
   */
  GOOGLE_CLIENT_ID: z
    .string()
    .trim()
    .regex(/^[\w-]+\.apps\.googleusercontent\.com$/, 'must look like 1234-abc.apps.googleusercontent.com')
    .optional(),
  GOOGLE_CLIENT_SECRET: z.string().trim().min(10).optional(),
  /** Contact address shown in the privacy policy and terms (e.g. a support inbox). */
  SUPPORT_EMAIL: z.email().optional(),
  /**
   * Google Search Console "HTML file" verification, to prove you own the site for the OAuth consent screen:
   * the file name Google gives you, e.g. google1a2b3c4d5e6f7a8b.html. The app then serves that file.
   */
  GOOGLE_SITE_VERIFICATION: z
    .string()
    .trim()
    .regex(/^google[0-9a-f]{8,32}\.html$/, 'must be the file name Google gives, like google1a2b3c4d.html')
    .optional(),
  /**
   * Reject passwords found in data breaches (Have I Been Pwned, k-anonymity: only 5 characters of a SHA-1 hash leave
   * the server). If the service is unreachable, passwords are accepted on the other rules alone.
   */
  PASSWORD_BREACH_CHECK: z.enum(['on', 'off']).default('on'),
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
  if (Boolean(config.GOOGLE_CLIENT_ID) !== Boolean(config.GOOGLE_CLIENT_SECRET)) {
    throw new Error('Set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, or neither');
  }
  return config;
}
