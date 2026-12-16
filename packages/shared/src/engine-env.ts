import { z } from 'zod';

/**
 * Settings of the execution engine, shared by the worker and the API (which can run the worker in-process). Spread
 * into each app's env schema.
 */
export const engineEnvShape = {
  /** 32 random bytes, base64. Encrypts webhook secrets at rest. Without it, push mode is unavailable. */
  APP_ENCRYPTION_KEY: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/, 'must be 32 random bytes, base64-encoded (44 characters)')
    .optional(),
  WEBHOOK_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
  /** Allow webhooks to private addresses (localhost). Development and tests only; refused in production. */
  WEBHOOK_ALLOW_PRIVATE_NETWORKS: z
    .enum(['true', 'false'])
    .transform((v) => v === 'true')
    .default(false),
  /** Queue messages one worker process handles at once. */
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(5),
  /** Database size budget (MB). Free Supabase: 500. Retention of finished jobs shortens as the database nears it. */
  STORAGE_BUDGET_MB: z.coerce.number().int().min(50).max(1_000_000).default(500),
};

/** Refuse dangerous combinations, e.g. private-network webhooks in production (an SSRF hole). */
export function checkEngineEnv(env: { NODE_ENV: string; WEBHOOK_ALLOW_PRIVATE_NETWORKS: boolean }) {
  if (env.NODE_ENV === 'production' && env.WEBHOOK_ALLOW_PRIVATE_NETWORKS) {
    throw new Error('WEBHOOK_ALLOW_PRIVATE_NETWORKS must not be enabled in production');
  }
}
