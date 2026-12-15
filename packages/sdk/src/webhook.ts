import { createHmac, timingSafeEqual } from 'node:crypto';

/** The body DeadLetter POSTs to your webhook in push mode. */
export interface WebhookDelivery {
  type: 'job.run';
  /** `<jobId>:<attempt>`; also sent as the Idempotency-Key header. Use it to ignore a repeated delivery. */
  deliveryId: string;
  attempt: number;
  trigger: 'INITIAL' | 'AUTO_RETRY' | 'MANUAL_RETRY' | 'REPLAY';
  job: { id: string; externalId: string; queue: string; name: string; type: string };
  payload: unknown;
  metadata: Record<string, unknown>;
}

type Headers = Record<string, string | string[] | undefined> | { get(name: string): string | null };

const header = (h: Headers, name: string): string | undefined => {
  if (typeof (h as { get?: unknown }).get === 'function')
    return (h as { get(n: string): string | null }).get(name) ?? undefined;
  const v = (h as Record<string, string | string[] | undefined>)[name];
  return Array.isArray(v) ? v[0] : v;
};

/**
 * Check that a webhook request really comes from DeadLetter and is recent: recomputes the HMAC-SHA256 signature over
 * `<timestamp>.<raw body>` with your webhook secret, compares in constant time, and rejects timestamps more than
 * `toleranceSec` (default 300) away. Pass the raw request body exactly as received, before JSON parsing.
 *
 *   app.post('/deadletter', express.raw({ type: 'application/json' }), (req, res) => {
 *     if (!verifyWebhook(process.env.DEADLETTER_WEBHOOK_SECRET!, req.headers, req.body.toString())) {
 *       return res.sendStatus(401);
 *     }
 *     const delivery = JSON.parse(req.body.toString()) as WebhookDelivery;
 *     // run the job; respond 2xx on success, 4xx for a permanent failure, 5xx to have it retried
 *   });
 */
export function verifyWebhook(
  secret: string,
  headers: Headers,
  rawBody: string,
  opts: { toleranceSec?: number; now?: number } = {},
): boolean {
  const signature = header(headers, 'x-deadletter-signature');
  const timestamp = Number(header(headers, 'x-deadletter-timestamp'));
  if (!signature || !Number.isFinite(timestamp)) return false;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (Math.abs(now - timestamp) > (opts.toleranceSec ?? 300)) return false;
  const expected = Buffer.from(`v1=${createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex')}`);
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
