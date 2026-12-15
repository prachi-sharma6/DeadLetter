import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';

/**
 * Outbound webhook delivery that is safe against SSRF (server-side request forgery):
 *  - the host is resolved once and the connection is made to that exact, checked address (no second lookup an
 *    attacker could rebind to an internal address);
 *  - private, loopback, link-local, metadata, multicast and reserved ranges are refused, for IPv4 and IPv6,
 *    including IPv4-mapped IPv6 and IP literals;
 *  - redirects are not followed, the response body is capped and every phase has a timeout.
 */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // link-local, including cloud metadata (169.254.169.254)
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv4');
}
for (const [net, prefix] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64 can reach IPv4 internals
  ['100::', 64],
  ['2001:db8::', 32],
  ['fc00::', 7],
  ['fe80::', 10],
  ['ff00::', 8],
] as const) {
  blocked.addSubnet(net, prefix, 'ipv6');
}

/** True if an address must never be contacted. */
export function isForbiddenAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return blocked.check(address, 'ipv4');
  if (family === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
    if (mapped) return blocked.check(mapped[1]!, 'ipv4');
    return blocked.check(address, 'ipv6');
  }
  return true; // not an IP at all
}

export interface WebhookRequest {
  url: string;
  body: string;
  headers: Record<string, string>;
  timeoutMs: number;
  /** Development and tests only: allow private addresses such as localhost. */
  allowPrivateNetworks?: boolean;
  maxResponseBytes?: number;
}

export type WebhookOutcome =
  | { ok: true; status: number; body: string; durationMs: number }
  | { ok: false; errorType: string; message: string; retryable: boolean; status?: number; durationMs: number };

class Blocked extends Error {}

/** Resolve the host, refuse forbidden addresses, and hand the checked address to the socket (pinning it). */
const safeLookup =
  (allowPrivate: boolean): LookupFunction =>
  (hostname, options, callback) => {
    dnsLookup(hostname, { all: true, family: options.family }, (err, addresses: LookupAddress[]) => {
      if (err) return callback(err, '', 4);
      const usable = addresses.filter((a) => allowPrivate || !isForbiddenAddress(a.address));
      // If any address is forbidden, refuse: a host must not mix public and internal addresses.
      if (!usable.length || usable.length !== addresses.length) {
        return callback(new Blocked(`${hostname} resolves to a private or reserved address`), '', 4);
      }
      const first = usable[0]!;
      if (options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, usable);
      callback(null, first.address, first.family);
    });
  };

export function deliverWebhook(req: WebhookRequest): Promise<WebhookOutcome> {
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  const fail = (errorType: string, message: string, retryable: boolean, status?: number): WebhookOutcome => ({
    ok: false,
    errorType,
    message,
    retryable,
    durationMs: elapsed(),
    ...(status ? { status } : {}),
  });

  let url: URL;
  try {
    url = new URL(req.url);
  } catch {
    return Promise.resolve(fail('WebhookBlocked', 'Webhook URL is not valid', false));
  }
  if (url.protocol !== 'https:' && !(req.allowPrivateNetworks && url.protocol === 'http:')) {
    return Promise.resolve(fail('WebhookBlocked', 'Webhook URL must use https', false));
  }
  if (url.username || url.password) {
    return Promise.resolve(fail('WebhookBlocked', 'Webhook URL must not contain credentials', false));
  }
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // IP literals skip DNS lookup entirely, so they are checked here.
  if (isIP(host) && !req.allowPrivateNetworks && isForbiddenAddress(host)) {
    return Promise.resolve(fail('WebhookBlocked', 'Webhook URL points to a private or reserved address', false));
  }
  const max = req.maxResponseBytes ?? 1024 * 1024;
  const client = url.protocol === 'https:' ? https : http;

  return new Promise((resolve) => {
    let settled = false;
    const done = (o: WebhookOutcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(o);
    };
    const request = client.request(
      url,
      {
        method: 'POST',
        headers: { ...req.headers, 'content-length': Buffer.byteLength(req.body).toString() },
        lookup: safeLookup(Boolean(req.allowPrivateNetworks)),
        agent: false, // a fresh connection per delivery: no pooled socket to a previously resolved address
      },
      (res) => {
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        let size = 0;
        res.on('data', (c: Buffer) => {
          size += c.length;
          if (size > max) {
            res.destroy();
            done(fail('WebhookResponseTooLarge', `Response exceeded ${max} bytes`, true, status));
            return;
          }
          chunks.push(c);
        });
        res.on('error', (err) => done(fail('NetworkError', err.message, true, status)));
        res.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          if (status >= 200 && status < 300) return done({ ok: true, status, body, durationMs: elapsed() });
          if (status >= 300 && status < 400)
            return done(fail('HttpError', `Webhook redirected (${status}); redirects are not followed`, false, status));
          // 4xx means the receiver rejected the job itself, except timeouts, rate limits and conflicts.
          const retryable = status >= 500 || [408, 409, 425, 429].includes(status);
          const detail = body.slice(0, 300).replace(/\s+/g, ' ').trim();
          done(fail('HttpError', `Webhook responded ${status}${detail ? `: ${detail}` : ''}`, retryable, status));
        });
      },
    );
    const timer = setTimeout(() => {
      request.destroy();
      done(fail('TimeoutError', `Webhook did not respond within ${req.timeoutMs} ms`, true));
    }, req.timeoutMs);
    request.on('error', (err) => {
      if (err instanceof Blocked) return done(fail('WebhookBlocked', err.message, false));
      done(fail('NetworkError', err.message, true));
    });
    request.end(req.body);
  });
}
