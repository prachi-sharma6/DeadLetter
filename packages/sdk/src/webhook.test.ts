import { describe, expect, it } from 'vitest';
import { signWebhook } from '@deadletter/core';
import { verifyWebhook } from './webhook';

// The server signs with @deadletter/core; the SDK must accept exactly those signatures and nothing else.
describe('verifyWebhook', () => {
  const secret = 'whsec_abc';
  const body = '{"type":"job.run"}';
  const ts = 1_800_000_000;
  const headers = { 'x-deadletter-signature': signWebhook(secret, ts, body), 'x-deadletter-timestamp': String(ts) };
  const now = ts * 1000;

  it('accepts a genuine, recent delivery (plain object or Fetch Headers)', () => {
    expect(verifyWebhook(secret, headers, body, { now })).toBe(true);
    expect(verifyWebhook(secret, new Headers(headers), body, { now })).toBe(true);
  });

  it('rejects a wrong secret, a changed body, a stale timestamp and missing headers', () => {
    expect(verifyWebhook('whsec_other', headers, body, { now })).toBe(false);
    expect(verifyWebhook(secret, headers, `${body} `, { now })).toBe(false);
    expect(verifyWebhook(secret, headers, body, { now: now + 301_000 })).toBe(false);
    expect(verifyWebhook(secret, {}, body, { now })).toBe(false);
    expect(verifyWebhook(secret, { ...headers, 'x-deadletter-signature': 'v1=00' }, body, { now })).toBe(false);
  });
});
