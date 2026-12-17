/**
 * A small Sentry client for the API, the worker and the browser (no SDK). It sends error events to Sentry's envelope
 * endpoint (https://develop.sentry.dev/sdk/data-model/envelopes/) with only the error's type, message and stack plus
 * the given context: never request bodies, payloads, headers or keys. The official SDKs instrument much more (and cost
 * CPU on Render's 0.1-CPU free instance); unexpected errors are all DeadLetter needs to report.
 *
 * Reports are best effort: a failed send is dropped, never retried and never thrown. Repeats of one error are sent at
 * most once a minute and a process sends at most `maxPerMinute` events, so a crash loop cannot use up the free quota.
 */

// This package compiles without DOM or Node types ("types": []); both runtimes provide these globals.
interface FetchInit {
  method: string;
  headers: Record<string, string>;
  body: string;
  keepalive?: boolean;
  signal?: unknown;
}
type FetchLike = (url: string, init: FetchInit) => Promise<unknown>;
declare const fetch: FetchLike;
declare const AbortSignal: { timeout(ms: number): unknown };
declare const crypto: { randomUUID(): string };
declare function setTimeout(fn: () => void, ms: number): unknown;

export interface Dsn {
  /** Envelope endpoint, e.g. https://o1.ingest.sentry.io/api/42/envelope/ */
  endpoint: string;
  /** Origin to allow in the browser's Content-Security-Policy `connect-src`. */
  origin: string;
  publicKey: string;
}

/** Parses `https://<key>@<host>/<projectId>`; `undefined` if it is not a DSN. */
export function parseDsn(dsn: string | undefined): Dsn | undefined {
  if (!dsn) return undefined;
  const m = /^https:\/\/([A-Za-z0-9]+)@([A-Za-z0-9.-]+(?::\d+)?)\/(\d+)\/?$/.exec(dsn.trim());
  if (!m) return undefined;
  const origin = `https://${m[2]!.toLowerCase()}`;
  return { endpoint: `${origin}/api/${m[3]}/envelope/`, origin, publicKey: m[1]! };
}

export interface StackFrame {
  filename: string;
  function: string;
  lineno?: number;
  colno?: number;
  in_app: boolean;
}

/** V8 (`at fn (file:1:2)`) and Firefox/Safari (`fn@file:1:2`) stacks, oldest frame first as Sentry expects. */
export function parseStack(stack: string | undefined): StackFrame[] {
  if (!stack) return [];
  const frames: StackFrame[] = [];
  for (const line of stack.split('\n').slice(0, 60)) {
    const v8 = /^\s*at (?:(.+?) \()?(.+?):(\d+):(\d+)\)?$/.exec(line);
    const gecko = v8 ? null : /^\s*(.*?)@(.+?):(\d+):(\d+)$/.exec(line);
    const m = v8 ?? gecko;
    if (!m) continue;
    const filename = m[2]!;
    frames.push({
      filename,
      function: m[1] || '?',
      lineno: Number(m[3]),
      colno: Number(m[4]),
      in_app: !/node_modules|^node:|^internal\//.test(filename),
    });
  }
  return frames.reverse();
}

export interface ErrorReporterOptions {
  dsn: string | undefined;
  platform: 'node' | 'javascript';
  /** Service name, e.g. `api`, `worker`, `web`. Sent as a tag. */
  service: string;
  release?: string;
  environment?: string;
  maxPerMinute?: number;
  /** Injected in tests. */
  fetch?: FetchLike;
  now?: () => number;
}

export interface ErrorReporter {
  readonly enabled: boolean;
  /** Report an unexpected error. `context` must not hold secrets or user data (route, ids, purpose are fine). */
  capture(
    err: unknown,
    context?: Record<string, string | number | boolean | undefined>,
    level?: 'error' | 'fatal',
  ): void;
  /** Wait (at most `timeoutMs`) for reports in flight, e.g. before the process exits. */
  flush(timeoutMs?: number): Promise<void>;
}

const MAX_MESSAGE = 1_000;

/**
 * The message as it may leave the process. Prisma's messages can quote query arguments (users' job data), so only
 * their code is kept; credentials in URLs and DeadLetter API keys are masked anywhere else.
 */
export function safeErrorMessage(e: Error & { code?: unknown }): string {
  if (e.name.startsWith('PrismaClient')) {
    return typeof e.code === 'string' ? `database error ${e.code}` : 'database error (message withheld)';
  }
  return String(e.message)
    .replace(/\/\/[^\s/:@]+:[^\s/@]+@/g, '//[REDACTED]@')
    .replace(/\bdl_(live|test)_[A-Za-z0-9_-]+/g, 'dl_$1_[REDACTED]')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]+/gi, '$1 [REDACTED]')
    .slice(0, MAX_MESSAGE);
}

export function createErrorReporter(opts: ErrorReporterOptions): ErrorReporter {
  const dsn = parseDsn(opts.dsn);
  if (!dsn) return { enabled: false, capture: () => undefined, flush: () => Promise.resolve() };

  const doFetch: FetchLike = opts.fetch ?? ((url, init) => fetch(url, init));
  const now = opts.now ?? Date.now;
  const maxPerMinute = opts.maxPerMinute ?? 20;
  const lastSent = new Map<string, number>();
  let windowStart = 0;
  let sentInWindow = 0;
  const inFlight = new Set<Promise<unknown>>();

  const allow = (fingerprint: string): boolean => {
    const t = now();
    if (t - windowStart >= 60_000) {
      windowStart = t;
      sentInWindow = 0;
    }
    const prev = lastSent.get(fingerprint);
    if ((prev !== undefined && t - prev < 60_000) || sentInWindow >= maxPerMinute) return false;
    if (lastSent.size > 500) lastSent.clear();
    lastSent.set(fingerprint, t);
    sentInWindow++;
    return true;
  };

  return {
    enabled: true,
    capture(err, context = {}, level = 'error') {
      const e = err instanceof Error ? err : new Error(typeof err === 'string' ? err : 'Non-error value thrown');
      const type = e.name || 'Error';
      const value = safeErrorMessage(e);
      const frames = parseStack(e.stack);
      const top = frames.at(-1);
      if (!allow(`${type}|${value}|${top?.filename}:${top?.lineno}`)) return;

      const eventId = crypto.randomUUID().replaceAll('-', '');
      const sentAt = new Date(now()).toISOString();
      const tags: Record<string, string> = { service: opts.service };
      const extra: Record<string, string | number | boolean> = {};
      for (const [k, v] of Object.entries(context)) if (v !== undefined) extra[k] = v;
      const event = {
        event_id: eventId,
        timestamp: now() / 1000,
        platform: opts.platform,
        level,
        logger: opts.service,
        ...(opts.release ? { release: opts.release } : {}),
        ...(opts.environment ? { environment: opts.environment } : {}),
        tags,
        extra,
        exception: { values: [{ type, value, ...(frames.length ? { stacktrace: { frames } } : {}) }] },
      };
      const body = `${JSON.stringify({ event_id: eventId, sent_at: sentAt })}\n${JSON.stringify({ type: 'event' })}\n${JSON.stringify(event)}\n`;
      const p = doFetch(dsn.endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-sentry-envelope',
          'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${dsn.publicKey}, sentry_client=deadletter/1.0`,
        },
        body,
        keepalive: opts.platform === 'javascript',
        signal: AbortSignal.timeout(5_000),
      })
        .catch(() => undefined)
        .finally(() => inFlight.delete(p));
      inFlight.add(p);
    },
    async flush(timeoutMs = 2_000) {
      await Promise.race([
        Promise.all([...inFlight]),
        new Promise<void>((r) => {
          const t: unknown = setTimeout(() => r(), timeoutMs);
          (t as { unref?: () => void }).unref?.(); // Node: don't keep the process alive for this timer
        }),
      ]);
    },
  };
}
