import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import type { PrismaClient } from '@deadletter/db';
import type { ErrorReporter } from '@deadletter/shared';
import { createApp } from '../src/app';
import { ORIGIN, PASSWORD, createTestApp, type TestApp } from './harness';

const DSN = 'https://abc123@o42.ingest.sentry.io/1234';

let plain: TestApp;
let tracked: TestApp;
beforeAll(async () => {
  plain = await createTestApp();
  tracked = await createTestApp({ env: { SENTRY_DSN: DSN } });
});
afterAll(async () => {
  await plain.close();
  await tracked.close();
});

describe('error tracking', () => {
  it('exposes no DSN and no extra connect-src by default', async () => {
    const res = await request(plain.app).get('/api/client-config');
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sentryDsn: null });
    expect(String(res.headers['content-security-policy'])).toMatch(/connect-src 'self'(;|$)/);
  });

  it('gives the browser the public DSN and lets it reach Sentry', async () => {
    const res = await request(tracked.app).get('/api/client-config');
    expect(res.body.sentryDsn).toBe(DSN);
    expect(String(res.headers['content-security-policy'])).toMatch(
      /connect-src 'self' https:\/\/o42\.ingest\.sentry\.io(;|$)/,
    );
  });

  it('reports unexpected errors with the route pattern, and still answers a plain 500', async () => {
    const capture = vi.fn();
    const reporter: ErrorReporter = { enabled: true, capture, flush: () => Promise.resolve() };
    // A database that fails every call the way an unexpected bug would.
    const failing = new Proxy({} as PrismaClient, {
      get: () => new Proxy({}, { get: () => () => Promise.reject(new Error('kaboom')) }),
    });
    const t = tracked;
    const app = createApp({
      config: t.config,
      logger: t.logger,
      db: t.db,
      redis: t.redis,
      identity: { db: failing, mailer: t.mailer, appOrigin: ORIGIN },
      reporter,
    });
    const res = await request(app)
      .post('/api/auth/login')
      .set('origin', ORIGIN)
      .send({ email: 'someone@example.test', password: PASSWORD });
    expect(res.status).toBe(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect(JSON.stringify(res.body)).not.toContain('kaboom');
    expect(capture).toHaveBeenCalledTimes(1);
    const [err, context] = capture.mock.calls[0] as [Error, Record<string, unknown>];
    expect(err.message).toBe('kaboom');
    expect(context).toMatchObject({ method: 'POST', route: '/api/auth/login' });
    expect(context.requestId).toEqual(expect.any(String));
  });
});
