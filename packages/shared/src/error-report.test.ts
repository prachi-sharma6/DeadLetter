import { describe, expect, it, vi } from 'vitest';
import { createErrorReporter, parseDsn, parseStack, safeErrorMessage } from './error-report';

const DSN = 'https://abc123@o42.ingest.sentry.io/1234';

describe('parseDsn', () => {
  it('derives the envelope endpoint and origin', () => {
    expect(parseDsn(DSN)).toEqual({
      endpoint: 'https://o42.ingest.sentry.io/api/1234/envelope/',
      origin: 'https://o42.ingest.sentry.io',
      publicKey: 'abc123',
    });
  });
  it('rejects anything else', () => {
    for (const bad of [undefined, '', 'http://abc@host/1', 'https://host/1', 'https://abc@host/x', 'nonsense'])
      expect(parseDsn(bad)).toBeUndefined();
  });
});

describe('parseStack', () => {
  it('reads V8 and Firefox frames, oldest first', () => {
    const v8 = `Error: boom\n    at inner (/app/src/a.ts:10:5)\n    at /app/node_modules/x/index.js:2:3\n    at node:internal/timers:1:1`;
    expect(parseStack(v8)).toEqual([
      { filename: 'node:internal/timers', function: '?', lineno: 1, colno: 1, in_app: false },
      { filename: '/app/node_modules/x/index.js', function: '?', lineno: 2, colno: 3, in_app: false },
      { filename: '/app/src/a.ts', function: 'inner', lineno: 10, colno: 5, in_app: true },
    ]);
    expect(parseStack('render@https://x.dev/assets/i.js:1:200')).toEqual([
      { filename: 'https://x.dev/assets/i.js', function: 'render', lineno: 1, colno: 200, in_app: true },
    ]);
  });
});

function setup(now = { t: 1_000_000 }) {
  const fetch = vi.fn().mockResolvedValue({ ok: true });
  const reporter = createErrorReporter({
    dsn: DSN,
    platform: 'node',
    service: 'api',
    release: 'abc',
    environment: 'production',
    maxPerMinute: 3,
    fetch,
    now: () => now.t,
  });
  return { fetch, reporter, now };
}

describe('createErrorReporter', () => {
  it('is a no-op without a DSN', async () => {
    const r = createErrorReporter({ dsn: undefined, platform: 'node', service: 'api' });
    expect(r.enabled).toBe(false);
    r.capture(new Error('x'));
    await r.flush();
  });

  it('sends one envelope with the error, tags and context only', async () => {
    const { fetch, reporter } = setup();
    reporter.capture(new TypeError('bad thing'), { route: '/api/x', skipped: undefined });
    await reporter.flush();
    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [string, { headers: Record<string, string>; body: string }];
    expect(url).toBe('https://o42.ingest.sentry.io/api/1234/envelope/');
    expect(init.headers['x-sentry-auth']).toContain('sentry_key=abc123');
    const [header, item, event] = init.body
      .trimEnd()
      .split('\n')
      .map((l) => JSON.parse(l) as Record<string, unknown>);
    expect(header!.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(item).toEqual({ type: 'event' });
    expect(event).toMatchObject({
      platform: 'node',
      level: 'error',
      release: 'abc',
      environment: 'production',
      tags: { service: 'api' },
      extra: { route: '/api/x' },
      exception: { values: [{ type: 'TypeError', value: 'bad thing' }] },
    });
  });

  it('sends a repeated error once a minute and caps events per minute', async () => {
    const { fetch, reporter, now } = setup();
    const same = new Error('same');
    reporter.capture(same);
    reporter.capture(same);
    expect(fetch).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) reporter.capture(new Error(`e${i}`));
    expect(fetch).toHaveBeenCalledTimes(3); // capped at maxPerMinute
    now.t += 60_000;
    reporter.capture(same);
    expect(fetch).toHaveBeenCalledTimes(4);
    await reporter.flush();
  });

  it('never throws when sending fails', async () => {
    const fetch = vi.fn().mockRejectedValue(new Error('offline'));
    const r = createErrorReporter({ dsn: DSN, platform: 'node', service: 'api', fetch });
    expect(() => r.capture('a string')).not.toThrow();
    await r.flush();
  });
});

describe('safeErrorMessage', () => {
  it('withholds Prisma messages, which can quote user data', () => {
    const e = Object.assign(new Error('Invalid prisma.job.create(): { payload: { card: "4111…" } }'), {
      name: 'PrismaClientKnownRequestError',
      code: 'P2002',
    });
    expect(safeErrorMessage(e)).toBe('database error P2002');
    expect(safeErrorMessage(Object.assign(new Error('x'), { name: 'PrismaClientValidationError' }))).toBe(
      'database error (message withheld)',
    );
  });
  it('masks credentials and keys', () => {
    expect(
      safeErrorMessage(
        new Error('connect postgresql://u:p%40ss@host/db failed for dl_live_abc123 with Bearer eyJhbGciOi.x.y'),
      ),
    ).toBe('connect postgresql://[REDACTED]@host/db failed for dl_live_[REDACTED] with Bearer [REDACTED]');
  });
});
