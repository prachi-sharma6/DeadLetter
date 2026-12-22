import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, newTotpSecret, totpStep, totpUri, verifyTotp } from './totp';

// RFC 6238 appendix B test secret ("12345678901234567890"), SHA-1.
const RFC_SECRET = base32Encode(Buffer.from('12345678901234567890'));

describe('TOTP', () => {
  it('matches the RFC 6238 test vectors (last 6 digits)', () => {
    const vectors: [number, string][] = [
      [59, '287082'],
      [1111111109, '081804'],
      [1111111111, '050471'],
      [1234567890, '005924'],
      [2000000000, '279037'],
    ];
    for (const [t, code] of vectors) expect(hotp(RFC_SECRET, Math.floor(t / 30))).toBe(code);
  });

  it('round-trips base32 and makes 160-bit secrets', () => {
    expect(base32Decode(RFC_SECRET).toString()).toBe('12345678901234567890');
    expect(base32Decode(newTotpSecret())).toHaveLength(20);
  });

  it('accepts one step of clock drift either way, and refuses replays', () => {
    const now = 1_700_000_000_000;
    const step = totpStep(now);
    const secret = newTotpSecret();
    expect(verifyTotp(secret, hotp(secret, step), { now })).toBe(step);
    expect(verifyTotp(secret, hotp(secret, step - 1), { now })).toBe(step - 1);
    expect(verifyTotp(secret, hotp(secret, step + 1), { now })).toBe(step + 1);
    expect(verifyTotp(secret, hotp(secret, step - 2), { now })).toBeNull();
    expect(verifyTotp(secret, hotp(secret, step), { now, lastUsedStep: step })).toBeNull();
    expect(verifyTotp(secret, 'abcdef', { now })).toBeNull();
  });

  it('builds the otpauth link authenticator apps read', () => {
    const url = new URL(totpUri('ABC', 'a@b.test'));
    expect(url.protocol).toBe('otpauth:');
    expect(url.searchParams.get('issuer')).toBe('DeadLetter');
    expect(url.searchParams.get('secret')).toBe('ABC');
  });
});
