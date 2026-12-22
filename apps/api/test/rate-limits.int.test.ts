import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { closeRedis, createRedis } from '@deadletter/runtime';
import { RULES, RateLimiter } from '../src/http/rate-limit';
import { ORIGIN, createTestApp, type TestApp } from './harness';

/**
 * Rate limits: exact counts under concurrency, independent subjects, windows that reset, a limiter that keeps
 * protecting when Redis is down, and the limits on the public entry points (sign-up, password reset, sign-in).
 */
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ rateLimits: 'on' });
});
afterAll(() => t.close());
beforeEach(async () => {
  // Counters from earlier runs (same local IP) live in the test Redis for up to an hour; start clean.
  const stale = await t.redis.keys('dl:rl:*');
  if (stale.length) await t.redis.del(...stale);
});

const rule = (limit: number, windowMs = 60_000) => ({ name: `test-${limit}-${windowMs}`, limit, windowMs });

describe('the limiter', () => {
  it('allows exactly the limit, even when every request arrives at once', async () => {
    const limiter = new RateLimiter(t.redis, t.logger);
    const results = await Promise.all(Array.from({ length: 40 }, () => limiter.hit(rule(7), 'burst')));
    expect(results.filter((r) => r.allowed)).toHaveLength(7);
    const refused = results.find((r) => !r.allowed)!;
    expect(refused.remaining).toBe(0);
    expect(refused.retryAfterMs).toBeGreaterThan(0);
    expect(refused.retryAfterMs).toBeLessThanOrEqual(60_000);
  });

  it('counts each subject separately', async () => {
    const limiter = new RateLimiter(t.redis, t.logger);
    for (let i = 0; i < 3; i++) await limiter.hit(rule(3), 'alice');
    expect((await limiter.hit(rule(3), 'alice')).allowed).toBe(false);
    expect((await limiter.hit(rule(3), 'bob')).allowed).toBe(true);
  });

  it('opens again when the window ends', async () => {
    const limiter = new RateLimiter(t.redis, t.logger);
    const short = rule(2, 300);
    await limiter.hit(short, 'w');
    await limiter.hit(short, 'w');
    expect((await limiter.hit(short, 'w')).allowed).toBe(false);
    await new Promise((r) => setTimeout(r, 400));
    expect((await limiter.hit(short, 'w')).allowed).toBe(true);
  });

  it('keeps limiting in memory when Redis is unreachable (never fails open, never fails every request)', async () => {
    const dead = createRedis({ url: 'redis://127.0.0.1:1', name: 'dead', logger: t.logger, role: 'request' });
    try {
      const limiter = new RateLimiter(dead, t.logger);
      const results = [];
      for (let i = 0; i < 5; i++) results.push(await limiter.hit(rule(3), 'offline'));
      expect(results.map((r) => r.allowed)).toEqual([true, true, true, false, false]);
    } finally {
      await closeRedis(dead);
    }
  });
});

describe('public entry points', () => {
  const post = (path: string, body: object) => request(t.app).post(path).set('origin', ORIGIN).send(body);

  it(`limits sign-ups per address to ${RULES.signupIp.limit} an hour`, async () => {
    for (let i = 0; i < RULES.signupIp.limit; i++) {
      const r = await post('/api/auth/signup', {
        name: 'Rate',
        email: `rate-${Date.now()}-${i}@example.test`,
        password: 'Long enough password 123!',
        confirmPassword: 'Long enough password 123!',
      });
      expect(r.status).toBe(201);
    }
    const over = await post('/api/auth/signup', {
      name: 'Rate',
      email: `rate-over-${Date.now()}@example.test`,
      password: 'long enough password 123',
    });
    expect(over.status).toBe(429);
    expect(Number(over.headers['retry-after'])).toBeGreaterThan(0);
  });

  it(`limits password-reset emails per address to ${RULES.forgotEmail.limit} an hour, without revealing accounts`, async () => {
    const email = `nobody-${Date.now()}@example.test`;
    for (let i = 0; i < RULES.forgotEmail.limit; i++) {
      expect((await post('/api/auth/forgot-password', { email })).status).toBe(200);
    }
    expect((await post('/api/auth/forgot-password', { email })).status).toBe(429);
  });

  it(`limits sign-in attempts per address to ${RULES.loginIp.limit} per 15 minutes across accounts`, async () => {
    const statuses = [];
    for (let i = 0; i <= RULES.loginIp.limit; i++) {
      statuses.push(
        (await post('/api/auth/login', { email: `spray-${i}@example.test`, password: 'guess guess guess' })).status,
      );
    }
    expect(statuses.slice(0, RULES.loginIp.limit).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('limits API requests per address before looking the key up', async () => {
    // Fill this address's window, as if it had already sent its limit this minute (IPv4 and IPv6-mapped forms).
    for (const ip of ['127.0.0.1', '::ffff:127.0.0.1', '::1']) {
      await t.redis.set(`dl:rl:v1-ip:${ip}`, '1200', 'PX', 60_000);
    }
    const res = await request(t.app).get('/v1/project').set('authorization', 'Bearer dl_live_wrong');
    expect(res.status).toBe(429);
    expect(res.body.error.code).toBe('RATE_LIMITED');
  });
});
