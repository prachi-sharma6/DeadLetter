import { describe, expect, it } from 'vitest';
import {
  decryptSecret,
  encryptSecret,
  generateWebhookSecret,
  parseEncryptionKey,
  verifyWebhookSignature,
  signWebhook,
} from './crypto';
import { deliverWebhook, isForbiddenAddress } from './webhook';

describe('SSRF address checks', () => {
  it.each([
    '127.0.0.1',
    '10.1.2.3',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254', // cloud metadata
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1', // IPv4-mapped loopback
    '::ffff:10.0.0.1',
    '64:ff9b::a00:1',
    'not-an-ip',
  ])('refuses %s', (ip) => expect(isForbiddenAddress(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '104.16.0.1', '2606:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isForbiddenAddress(ip)).toBe(false),
  );

  it('refuses insecure, credentialed and private-literal URLs before connecting', async () => {
    const base = { body: '{}', headers: {}, timeoutMs: 1_000 };
    for (const url of [
      'http://example.com',
      'https://u:p@example.com',
      'https://10.0.0.1/x',
      'https://[::1]/x',
      'nope',
    ]) {
      const r = await deliverWebhook({ ...base, url });
      expect(r, url).toMatchObject({ ok: false, errorType: 'WebhookBlocked', retryable: false });
    }
  });

  it('refuses hostnames that resolve to private addresses (checked at connect time)', async () => {
    const r = await deliverWebhook({ url: 'https://localhost/x', body: '{}', headers: {}, timeoutMs: 2_000 });
    expect(r).toMatchObject({ ok: false, errorType: 'WebhookBlocked' });
  });
});

describe('secret encryption', () => {
  const key = parseEncryptionKey(Buffer.alloc(32, 1).toString('base64'));

  it('round-trips, uses a fresh IV each time and binds the ciphertext to its owner', () => {
    const secret = generateWebhookSecret();
    const a = encryptSecret(secret, key, 'project-a');
    expect(a).not.toBe(encryptSecret(secret, key, 'project-a'));
    expect(decryptSecret(a, key, 'project-a')).toBe(secret);
    expect(() => decryptSecret(a, key, 'project-b')).toThrow();
    expect(() => decryptSecret(a, parseEncryptionKey(Buffer.alloc(32, 2).toString('base64')), 'project-a')).toThrow();
    // Tampering with the authentication tag is detected (GCM). The first character carries real bits.
    const [v, iv, tag, ct] = a.split('.') as [string, string, string, string];
    const forged = [v, iv, (tag.startsWith('A') ? 'B' : 'A') + tag.slice(1), ct].join('.');
    expect(() => decryptSecret(forged, key, 'project-a')).toThrow();
  });

  it('rejects keys of the wrong size', () => {
    expect(() => parseEncryptionKey(Buffer.alloc(16).toString('base64'))).toThrow(/32 bytes/);
  });

  it('verifies signatures and rejects stale ones', () => {
    const now = 1_800_000_000_000;
    const ts = now / 1000;
    const sig = signWebhook('s', ts, 'body');
    expect(verifyWebhookSignature('s', sig, ts, 'body', { now })).toBe(true);
    expect(verifyWebhookSignature('s', sig, ts, 'body2', { now })).toBe(false);
    expect(verifyWebhookSignature('s', sig, ts, 'body', { now: now + 600_000 })).toBe(false);
  });
});
