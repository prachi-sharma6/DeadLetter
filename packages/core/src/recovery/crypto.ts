import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Secrets at rest (webhook signing secrets) are encrypted with AES-256-GCM under the app key `APP_ENCRYPTION_KEY`
 * (32 random bytes, base64). The ciphertext is bound to its owner (associated data), so a value copied to another
 * project's row does not decrypt. Format: `v1.<iv>.<tag>.<ciphertext>` (base64url).
 */
export function parseEncryptionKey(base64: string): Buffer {
  const key = Buffer.from(base64, 'base64');
  if (key.length !== 32) throw new Error('APP_ENCRYPTION_KEY must be 32 bytes, base64-encoded');
  return key;
}

export function encryptSecret(plain: string, key: Buffer, owner: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(owner));
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), ct]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(encoded: string, key: Buffer, owner: string): string {
  const [version, iv, tag, ct] = encoded.split('.');
  if (version !== 'v1' || !iv || !tag || !ct) throw new Error('Unsupported secret format');
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
  decipher.setAAD(Buffer.from(owner));
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString('utf8');
}

export const generateWebhookSecret = () => `whsec_${randomBytes(32).toString('base64url')}`;

/**
 * Webhook signature: `v1=<hex HMAC-SHA256(secret, "<timestamp>.<body>")>`, sent with the timestamp header. The
 * receiver recomputes it and rejects stale timestamps, which stops forged and replayed deliveries.
 */
export function signWebhook(secret: string, timestamp: number, body: string): string {
  return `v1=${createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')}`;
}

export function verifyWebhookSignature(
  secret: string,
  signature: string,
  timestamp: number,
  body: string,
  opts: { toleranceSec?: number; now?: number } = {},
): boolean {
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (!Number.isFinite(timestamp) || Math.abs(now - timestamp) > (opts.toleranceSec ?? 300)) return false;
  const expected = Buffer.from(signWebhook(secret, timestamp, body));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
