import request from 'supertest';
import { createDb } from '@deadletter/db';
import { truncateAllTables } from '@deadletter/db/testing';
import { DisabledMailer, MemoryMailer, type Mailer } from '@deadletter/core';
import { closeRedis, createLogger, createRedis, waitForRedis } from '@deadletter/runtime';
import { createApp } from '../src/app';
import { loadApiConfig } from '../src/config';

export const ORIGIN = 'http://localhost:5173';
export const PASSWORD = 'Correct horse battery 9!';
/** A fixed key for encrypting authenticator secrets in tests. */
export const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7);

let n = 0;
export const uniqueEmail = (tag = 'user') => `${tag}-${Date.now().toString(36)}-${(n++).toString(36)}@example.test`;

/**
 * The real app wired to the test database and Redis. Email goes to an in-memory mailer (or is disabled) so tests can
 * follow verification and invitation links.
 */
export async function createTestApp(
  opts: {
    rateLimits?: 'on' | 'off';
    email?: 'memory' | 'disabled';
    env?: Record<string, string>;
    breachCheck?: (password: string) => Promise<boolean>;
  } = {},
) {
  const config = loadApiConfig({
    ...process.env,
    LOG_LEVEL: 'silent',
    APP_ORIGIN: ORIGIN,
    RATE_LIMITS: opts.rateLimits ?? 'off',
    ...opts.env,
  });
  const logger = createLogger({ service: 'api-test', level: 'silent' });
  const db = createDb({ url: config.DATABASE_URL, poolMax: 5 });
  const redis = createRedis({ url: config.REDIS_URL, name: 'api-test', logger, role: 'request' });
  await waitForRedis(redis);
  const mailer: Mailer = opts.email === 'disabled' ? new DisabledMailer() : new MemoryMailer();
  const app = createApp({
    config,
    logger,
    db,
    redis,
    identity: { db, mailer, appOrigin: ORIGIN, encryptionKey: TEST_ENCRYPTION_KEY, breachCheck: opts.breachCheck },
  });
  return {
    app,
    db,
    redis,
    config,
    logger,
    mailer,
    /** A cookie-keeping client that sends our Origin like a browser on the real site does. */
    client: () => request.agent(app).set('origin', ORIGIN),
    reset: () => truncateAllTables(db),
    close: async () => {
      await closeRedis(redis);
      await db.$disconnect();
    },
  };
}

export type TestApp = Awaited<ReturnType<typeof createTestApp>>;

/** Sign up a fresh user; returns the signed-in client, the user and their personal organization id. */
export async function signedUpUser(t: TestApp, name = 'Tester') {
  const client = t.client();
  const email = uniqueEmail(name.toLowerCase().replace(/\W/g, ''));
  const res = await client
    .post('/api/auth/signup')
    .send({ name, email, password: PASSWORD, confirmPassword: PASSWORD });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  const me = await client.get('/api/auth/me');
  return {
    client,
    email,
    user: res.body.data.user as { id: string; email: string },
    orgId: me.body.data.orgs[0].id as string,
  };
}

/** Follow the verification link from the last email sent to `email`. */
export async function verify(t: TestApp, email: string) {
  const link = (t.mailer as MemoryMailer).lastLinkTo(email);
  if (!link) throw new Error(`no email with a link sent to ${email}`);
  const token = new URL(link).searchParams.get('token');
  const res = await request(t.app).post('/api/auth/verify-email').set('origin', ORIGIN).send({ token });
  if (res.status !== 200) throw new Error(`verify failed: ${res.status}`);
}

/**
 * A signed-up owner with a fresh project and an API key for it. Use an app created with `email: 'disabled'` so key
 * creation does not wait for email verification.
 */
export async function projectWithKey(t: TestApp, scopes: string[] = ['jobs:write', 'jobs:read']) {
  const owner = await signedUpUser(t, 'Ingest');
  const project = (await owner.client.post(`/api/orgs/${owner.orgId}/projects`).send({ name: 'Ingest project' })).body
    .data as { id: string; name: string; slug: string };
  const created = await owner.client.post(`/api/projects/${project.id}/api-keys`).send({ name: 'sdk', scopes });
  if (created.status !== 201) throw new Error(`key creation failed: ${created.status} ${JSON.stringify(created.body)}`);
  const key = created.body.data.key as string;
  return {
    owner,
    project,
    key,
    keyId: created.body.data.apiKey.id as string,
    /** A client for the public API: bearer key, no cookies, no Origin (like a server-side SDK). */
    api: {
      get: (path: string) => request(t.app).get(path).set('authorization', `Bearer ${key}`),
      post: (path: string) => request(t.app).post(path).set('authorization', `Bearer ${key}`),
    },
  };
}
