import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeadLetter, DeadLetterError, serializeError, type DeadLetterOptions } from './client';
import type { DeadLetterEvent } from './types';

const KEY = `dl_live_0123456789ab_${'s'.repeat(43)}`;
const job = { id: 'j1', queue: 'emails', name: 'send' };

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  events: DeadLetterEvent[];
}

/** A fake DeadLetter server: records requests and answers with scripted responses (default: accept everything). */
function fakeServer(script: ((call: Call) => Response | Promise<Response> | 'network-error')[] = []) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (url: string, init?: RequestInit) => {
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as { events: DeadLetterEvent[] }) : { events: [] };
    const call = {
      url,
      method: init?.method ?? 'GET',
      headers: init?.headers as Record<string, string>,
      events: body.events,
    };
    calls.push(call);
    const step = script.shift();
    const out = step ? await step(call) : accept(call);
    if (out === 'network-error') throw new TypeError('fetch failed');
    return out;
  });
  return { calls, fetch: fetch as unknown as typeof globalThis.fetch };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const accept = (call: Call) =>
  json(200, {
    data: {
      results: call.events.map((e, index) => ({ index, id: e.id, status: 'accepted' })),
    },
  });

const logs: string[] = [];
const logger = { warn: (m: string) => logs.push(m), error: (m: string) => logs.push(m) };
const clients: DeadLetter[] = [];
function client(opts: DeadLetterOptions) {
  const dl = new DeadLetter({ apiKey: KEY, baseUrl: 'https://dl.test', logger, flushOnExit: false, ...opts });
  clients.push(dl);
  return dl;
}

afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(clients.splice(0).map((c) => c.shutdown(100)));
  logs.length = 0;
});

describe('configuration', () => {
  it('requires a well-formed key and https', () => {
    expect(() => new DeadLetter({ apiKey: '' })).toThrow(DeadLetterError);
    expect(() => new DeadLetter({ apiKey: 'sk_123' })).toThrow(/malformed/);
    expect(() => new DeadLetter({ apiKey: KEY, baseUrl: 'http://example.com' })).toThrow(/https/);
    expect(() => new DeadLetter({ apiKey: KEY, baseUrl: 'nope' })).toThrow(/not a URL/);
    const local = new DeadLetter({ apiKey: KEY, baseUrl: 'http://localhost:4000/', flushOnExit: false });
    expect(local.baseUrl).toBe('http://localhost:4000');
    void local.shutdown();
  });

  it('reads the key from DEADLETTER_API_KEY', async () => {
    vi.stubEnv('DEADLETTER_API_KEY', KEY);
    const dl = new DeadLetter({ flushOnExit: false });
    await dl.shutdown();
    vi.unstubAllEnvs();
  });

  it('does nothing when disabled', async () => {
    const server = fakeServer();
    const dl = new DeadLetter({ enabled: false, fetch: server.fetch });
    dl.report({ type: 'job.enqueued', job });
    await dl.flush();
    expect(server.calls).toHaveLength(0);
    expect(await dl.track(job, () => 42)).toBe(42);
  });
});

describe('batching', () => {
  it('sends buffered events together on flush, with auth, user agent and an idempotency key', async () => {
    const server = fakeServer();
    const dl = client({ fetch: server.fetch });
    dl.report({ type: 'job.enqueued', job });
    dl.report({ type: 'job.started', job, attempt: 1 });
    expect(server.calls).toHaveLength(0);
    await dl.flush();
    expect(server.calls).toHaveLength(1);
    const [call] = server.calls;
    expect(call!.url).toBe('https://dl.test/v1/events/batch');
    expect(call!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(call!.headers['user-agent']).toMatch(/^deadletter-sdk-node\//);
    expect(call!.headers['idempotency-key']).toMatch(/^[0-9a-f-]{36}$/);
    expect(call!.events.map((e) => e.type)).toEqual(['job.enqueued', 'job.started']);
    expect(call!.events.every((e) => e.id && e.timestamp)).toBe(true);
    expect(dl.stats()).toMatchObject({ buffered: 0, accepted: 2 });
  });

  it('flushes on its own every interval', async () => {
    vi.useFakeTimers();
    const server = fakeServer();
    const dl = client({ fetch: server.fetch, flushIntervalMs: 1_000 });
    dl.report({ type: 'job.enqueued', job });
    await vi.advanceTimersByTimeAsync(999);
    expect(server.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(server.calls).toHaveLength(1);
  });

  it('splits by count (100) and by size', async () => {
    const server = fakeServer();
    const dl = client({ fetch: server.fetch });
    for (let i = 0; i < 150; i++) dl.report({ type: 'job.log', job, message: `line ${i}` });
    await dl.flush();
    expect(server.calls.map((c) => c.events.length)).toEqual([100, 50]);

    server.calls.length = 0;
    const small = client({ fetch: server.fetch, maxBatchBytes: 16_384 });
    for (let i = 0; i < 4; i++)
      small.report({ type: 'job.enqueued', job: { ...job, id: `b${i}` }, payload: 'x'.repeat(6_000) });
    await small.flush();
    expect(server.calls.map((c) => c.events.length)).toEqual([2, 2]);
  });

  it('drops new events when the buffer is full, and says so once', () => {
    const dl = client({ fetch: fakeServer().fetch, maxBufferSize: 3, maxBatchSize: 100 });
    for (let i = 0; i < 5; i++) dl.report({ type: 'job.log', job, message: 'x' });
    expect(dl.stats()).toMatchObject({ buffered: 3, dropped: 2 });
    expect(logs.filter((l) => l.includes('dropping'))).toHaveLength(1);
  });
});

describe('delivery failures', () => {
  it('retries network errors and 5xx with the same idempotency key, honouring Retry-After', async () => {
    vi.useFakeTimers();
    const server = fakeServer([
      () => 'network-error',
      () => json(503, { error: { code: 'UNAVAILABLE' } }, { 'retry-after': '2' }),
    ]);
    vi.spyOn(Math, 'random').mockReturnValue(1); // jitter at its maximum: the first backoff is exactly 500 ms
    const dl = client({ fetch: server.fetch, flushIntervalMs: 60_000 });
    dl.report({ type: 'job.enqueued', job });
    const done = dl.flush();
    await vi.advanceTimersByTimeAsync(500);
    expect(server.calls).toHaveLength(2); // the 503 arrived at 500 ms
    await vi.advanceTimersByTimeAsync(1_999);
    expect(server.calls).toHaveLength(2); // waits the full Retry-After
    await vi.advanceTimersByTimeAsync(1);
    await done;
    expect(server.calls).toHaveLength(3);
    expect(new Set(server.calls.map((c) => c.headers['idempotency-key'])).size).toBe(1);
    expect(dl.stats()).toMatchObject({ accepted: 1, failedRequests: 2, buffered: 0 });
  });

  it('keeps events when the server stays down, and delivers them later', async () => {
    vi.useFakeTimers();
    const server = fakeServer([() => 'network-error', () => 'network-error']);
    const dl = client({ fetch: server.fetch, maxRetries: 1, flushIntervalMs: 60_000 });
    dl.report({ type: 'job.enqueued', job });
    const first = dl.flush();
    await vi.advanceTimersByTimeAsync(1_000);
    await first;
    expect(dl.stats()).toMatchObject({ buffered: 1, accepted: 0 });
    expect(logs.some((l) => l.includes('could not deliver'))).toBe(true);
    await dl.flush(); // server is back
    expect(dl.stats()).toMatchObject({ buffered: 0, accepted: 1 });
  });

  it('stops reporting after 401/403 instead of retrying forever', async () => {
    const server = fakeServer([() => json(401, { error: { code: 'UNAUTHENTICATED', message: 'revoked' } })]);
    const dl = client({ fetch: server.fetch });
    dl.report({ type: 'job.enqueued', job });
    await dl.flush();
    dl.report({ type: 'job.enqueued', job });
    await dl.flush();
    expect(server.calls).toHaveLength(1);
    expect(dl.stats()).toMatchObject({ dropped: 2, buffered: 0 });
    expect(logs.join()).toContain('reporting disabled (UNAUTHENTICATED: revoked)');
  });

  it('halves the batch size after 413 and resends', async () => {
    const server = fakeServer([() => json(413, { error: { code: 'PAYLOAD_TOO_LARGE' } })]);
    const dl = client({ fetch: server.fetch, maxBatchBytes: 40_000 });
    for (let i = 0; i < 4; i++)
      dl.report({ type: 'job.enqueued', job: { ...job, id: `p${i}` }, payload: 'x'.repeat(8_000) });
    await dl.flush();
    expect(server.calls.map((c) => c.events.length)).toEqual([4, 2, 2]);
    expect(dl.stats().accepted).toBe(4);
  });

  it('counts per-event rejections and duplicates', async () => {
    const server = fakeServer([
      () =>
        json(200, {
          data: {
            results: [
              { index: 0, status: 'duplicate' },
              { index: 1, status: 'rejected', error: { code: 'QUOTA_EXCEEDED', message: 'Daily job limit reached' } },
            ],
          },
        }),
    ]);
    const dl = client({ fetch: server.fetch });
    dl.report({ type: 'job.enqueued', job });
    dl.report({ type: 'job.enqueued', job: { ...job, id: 'j2' } });
    await dl.flush();
    expect(dl.stats()).toMatchObject({ duplicates: 1, rejected: 1 });
    expect(logs).toEqual(['DeadLetter: job.enqueued rejected (QUOTA_EXCEEDED): Daily job limit reached']);
  });

  it('gives up on shutdown after the timeout and reports the loss', async () => {
    const server = fakeServer(Array.from({ length: 10 }, () => () => 'network-error' as const));
    const dl = client({ fetch: server.fetch });
    dl.report({ type: 'job.enqueued', job });
    await dl.shutdown(50);
    expect(dl.stats()).toMatchObject({ buffered: 0, dropped: 1 });
    expect(logs.join()).toContain('shut down with 1 unsent events');
    dl.report({ type: 'job.enqueued', job });
    expect(dl.stats().dropped).toBe(2); // after shutdown, reports are no-ops
  });
});

describe('privacy', () => {
  it('redacts payloads, results, log data and credentials in errors before sending', async () => {
    const server = fakeServer();
    const dl = client({ fetch: server.fetch, redactKeys: ['ssnLast4'] });
    dl.report({ type: 'job.enqueued', job, payload: { to: 'a@b.c', password: 'p', ssnLast4: '1234' } });
    dl.report({ type: 'job.succeeded', job, attempt: 1, result: { token: 't', ok: true } });
    dl.report({ type: 'job.log', job, message: 'auth Bearer abcdefghijk', data: { apiKey: 'k' } });
    dl.report({
      type: 'job.failed',
      job,
      attempt: 1,
      error: { type: 'E', message: `bad key ${KEY}`, stack: 'Authorization: Bearer abcdefghijkl' },
    });
    await dl.flush();
    const sent = JSON.stringify(server.calls[0]!.events);
    for (const secret of ['"p"', '1234', '"t"', 'abcdefghijk', KEY, '"k"']) expect(sent).not.toContain(secret);
    expect(sent).toContain('a@b.c');
  });

  it('never writes API keys or payloads to the logs', async () => {
    const server = fakeServer([
      () => json(400, { error: { code: 'VALIDATION_ERROR', message: 'events: bad' } }),
      () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'Invalid API key' } }),
    ]);
    const dl = client({ fetch: server.fetch });
    dl.report({
      type: 'job.enqueued',
      job: { ...job, id: 'customer-42@example.com' },
      payload: { card: 'PAYLOAD-MARKER' },
    });
    await dl.flush();
    dl.report({ type: 'job.enqueued', job, payload: 'PAYLOAD-MARKER' });
    await dl.flush();
    expect(logs.length).toBeGreaterThan(0);
    const all = logs.join('\n');
    expect(all).not.toContain(KEY);
    expect(all).not.toContain(KEY.slice(-20));
    expect(all).not.toContain('PAYLOAD-MARKER');
    expect(all).not.toContain('customer-42');
  });
});

describe('track()', () => {
  it('reports enqueued, started and succeeded, and returns the result', async () => {
    const server = fakeServer();
    const dl = client({ fetch: server.fetch });
    const out = await dl.track({ id: 'order-7', queue: 'orders', name: 'charge', payload: { amount: 5 } }, (ctx) => {
      ctx.log('charging', { amount: 5 });
      return 'ok';
    });
    expect(out).toBe('ok');
    await dl.flush();
    const events = server.calls.flatMap((c) => c.events);
    expect(events.map((e) => e.type)).toEqual(['job.enqueued', 'job.started', 'job.log', 'job.succeeded']);
    expect(events[3]).toMatchObject({ attempt: 1, durationMs: expect.any(Number) });
    expect(events[3]).not.toHaveProperty('result'); // results are opt-in
  });

  it('reports the failure and re-throws the original error', async () => {
    const server = fakeServer();
    const dl = client({ fetch: server.fetch });
    class PaymentDeclined extends Error {}
    const boom = new PaymentDeclined('card declined');
    await expect(
      dl.track({ id: 'o', queue: 'orders', name: 'charge', attempt: 2, willRetry: (e) => e !== boom }, () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    await dl.flush();
    const events = server.calls.flatMap((c) => c.events);
    expect(events.map((e) => e.type)).toEqual(['job.started', 'job.failed']); // attempt 2: no enqueue
    expect(events[1]).toMatchObject({
      attempt: 2,
      willRetry: false,
      error: { type: 'PaymentDeclined', message: 'card declined' },
    });
  });
});

describe('verify()', () => {
  it('returns the project for a good key and throws the server error otherwise', async () => {
    const info = { project: { id: 'p', name: 'P', slug: 'p' }, key: { prefix: 'x', scopes: [] }, limits: {} };
    const server = fakeServer([
      () => json(200, { data: info }),
      () => json(401, { error: { code: 'UNAUTHENTICATED', message: 'This API key has been revoked' } }),
    ]);
    const dl = client({ fetch: server.fetch });
    expect(await dl.verify()).toEqual(info);
    await expect(dl.verify()).rejects.toMatchObject({ code: 'UNAUTHENTICATED', status: 401 });
  });
});

describe('serializeError', () => {
  it('uses the error class name, keeps the stack, and handles non-errors', () => {
    class QuotaError extends Error {}
    const typed = new TypeError('x');
    expect(serializeError(typed)).toMatchObject({ type: 'TypeError', message: 'x', stack: expect.any(String) });
    expect(serializeError(new QuotaError('q')).type).toBe('QuotaError');
    expect(serializeError('plain')).toEqual({ type: 'Error', message: 'plain' });
    expect(serializeError({ code: 7 })).toEqual({ type: 'Error', message: '{"code":7}' });
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(serializeError(cyclic).message).toBe('[object Object]');
  });
});
