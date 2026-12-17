import { randomUUID } from 'node:crypto';
import { redactText, redactValue } from '@deadletter/shared/redact';
import { DeadLetterAgent, type AgentOptions } from './agent';
import type { DeadLetterEvent, DeadLetterLogger, EventResult, JobErrorInfo, JobRef } from './types';

export const SDK_VERSION = '1.1.1';
export const DEFAULT_BASE_URL = 'https://deadletter.onrender.com';

const SERVER_MAX_BATCH = 100;
const MESSAGE_MAX = 2_000;
const STACK_MAX = 16_384;
const WARN_EVERY_MS = 60_000;

export interface DeadLetterOptions {
  /** Project API key (`dl_live_…`). Defaults to the `DEADLETTER_API_KEY` environment variable. */
  apiKey?: string;
  /** Defaults to `DEADLETTER_URL` or the hosted service. Must be https except for localhost. */
  baseUrl?: string;
  /** How often buffered events are sent. Default 1000 ms. */
  flushIntervalMs?: number;
  /** Events per request, at most 100 (the server's limit). */
  maxBatchSize?: number;
  /** Serialized bytes per request. Default 512 KB (the server accepts 1 MB bodies). */
  maxBatchBytes?: number;
  /** Events kept in memory while the server is unreachable; newer events are dropped beyond this. Default 10,000. */
  maxBufferSize?: number;
  /** Per-request timeout. Default 10 s. */
  timeoutMs?: number;
  /** Retries per request for network errors, 408, 429 and 5xx (exponential backoff with jitter). Default 5. */
  maxRetries?: number;
  /** Extra object keys to redact in payloads, results and log data before they leave the process. */
  redactKeys?: string[];
  /** `false` turns every call into a no-op (useful in tests). Default true. */
  enabled?: boolean;
  /** Send whatever is buffered when the process is about to exit. Default true. */
  flushOnExit?: boolean;
  /** Where warnings go. Defaults to `console`. The SDK never logs API keys or payloads. */
  logger?: DeadLetterLogger;
  /** Custom fetch, e.g. for proxies or tests. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

export interface DeadLetterStats {
  /** Events waiting to be sent. */
  buffered: number;
  /** Events the server accepted. */
  accepted: number;
  /** Events the server had already received (safe retries). */
  duplicates: number;
  /** Events the server rejected (invalid, over quota, too large). */
  rejected: number;
  /** Events dropped locally (buffer full, SDK disabled by an invalid key, shut down). */
  dropped: number;
  /** HTTP requests that failed and were retried or deferred. */
  failedRequests: number;
}

export interface TrackOptions extends Omit<JobRef, 'id'> {
  /** Your job id; generated if omitted. Pass the same id for every attempt of the same job. */
  id?: string;
  /** 1-based attempt number. Default 1. */
  attempt?: number;
  payload?: unknown;
  metadata?: Record<string, unknown>;
  /** Will your code run the job again after this failure? A function receives the error. Default false. */
  willRetry?: boolean | ((error: unknown) => boolean);
  /** Send the function's return value as the job result (redacted, ≤ 16 KB). Default false. */
  captureResult?: boolean;
}

export interface TrackContext {
  jobId: string;
  attempt: number;
  /** Add a line to the job's timeline in the dashboard. */
  log(message: string, data?: Record<string, unknown>, level?: 'info' | 'warn' | 'error'): void;
}

export interface ProjectInfo {
  project: { id: string; name: string; slug: string };
  key: { prefix: string; scopes: string[] };
  limits: { jobsPerDay: number; maxPayloadBytes: number; jobsToday: number };
}

/** Thrown by `verify()` and by the constructor for configuration problems. Never contains the API key. */
export class DeadLetterError extends Error {
  constructor(
    message: string,
    readonly code: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = 'DeadLetterError';
  }
}

const KEY_FORMAT = /^dl_(?:live|test)_[0-9a-f]{12}_[A-Za-z0-9_-]{32,64}$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504]);

const truncate = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** Turn anything thrown into the error shape DeadLetter groups by. */
export function serializeError(err: unknown): Required<Pick<JobErrorInfo, 'type' | 'message'>> & JobErrorInfo {
  if (err instanceof Error) {
    const ctor = (err.constructor as { name?: string } | undefined)?.name;
    const type = err.name && err.name !== 'Error' ? err.name : ctor && ctor !== 'Object' ? ctor : 'Error';
    return { type, message: err.message ?? '', ...(err.stack ? { stack: err.stack } : {}) };
  }
  if (typeof err === 'string') return { type: 'Error', message: err };
  let message: string;
  try {
    message = JSON.stringify(err) ?? String(err);
  } catch {
    message = String(err);
  }
  return { type: 'Error', message };
}

/**
 * Reports job events to DeadLetter. Events are buffered in memory and sent in batches every second; failed requests
 * are retried with backoff, and every event carries an id so a retried request is never counted twice. Reporting
 * never throws and never blocks your jobs: if DeadLetter is unreachable, events wait in the buffer.
 */
export class DeadLetter {
  private readonly apiKey: string;
  readonly baseUrl: string;
  private readonly flushIntervalMs: number;
  private readonly maxBatchSize: number;
  private maxBatchBytes: number;
  private readonly maxBufferSize: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly redactKeys: string[];
  private readonly enabled: boolean;
  /** Where the SDK writes warnings (never keys or payloads). */
  readonly logger: DeadLetterLogger;
  private readonly fetchImpl: typeof fetch;

  private buffer: DeadLetterEvent[] = [];
  private timer: ReturnType<typeof setInterval> | undefined;
  private flushing: Promise<void> | null = null;
  private disabledReason: string | null = null;
  private closed = false;
  private readonly abort = new AbortController();
  private readonly lastWarned = new Map<string, number>();
  private readonly onBeforeExit = () => {
    if (this.buffer.length) void this.flush();
  };
  private readonly counters = { accepted: 0, duplicates: 0, rejected: 0, dropped: 0, failedRequests: 0 };

  constructor(options: DeadLetterOptions = {}) {
    this.enabled = options.enabled ?? true;
    this.logger = options.logger ?? {
      // eslint-disable-next-line no-console
      warn: (m) => console.warn(m),
      // eslint-disable-next-line no-console
      error: (m) => console.error(m),
    };
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.apiKey = (options.apiKey ?? process.env.DEADLETTER_API_KEY ?? '').trim();
    this.baseUrl = (options.baseUrl ?? process.env.DEADLETTER_URL ?? DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.flushIntervalMs = Math.max(100, options.flushIntervalMs ?? 1_000);
    this.maxBatchSize = Math.min(SERVER_MAX_BATCH, Math.max(1, options.maxBatchSize ?? SERVER_MAX_BATCH));
    this.maxBatchBytes = Math.max(16_384, options.maxBatchBytes ?? 512 * 1024);
    this.maxBufferSize = Math.max(1, options.maxBufferSize ?? 10_000);
    this.timeoutMs = Math.max(1_000, options.timeoutMs ?? 10_000);
    this.maxRetries = Math.max(0, options.maxRetries ?? 5);
    this.redactKeys = options.redactKeys ?? [];
    if (!this.enabled) return;

    if (!this.apiKey) {
      throw new DeadLetterError('DeadLetter: no API key. Pass { apiKey } or set DEADLETTER_API_KEY.', 'NO_API_KEY');
    }
    if (!KEY_FORMAT.test(this.apiKey)) {
      throw new DeadLetterError('DeadLetter: the API key is malformed (expected dl_live_…).', 'INVALID_API_KEY');
    }
    let url: URL;
    try {
      url = new URL(this.baseUrl);
    } catch {
      throw new DeadLetterError(`DeadLetter: baseUrl is not a URL: ${this.baseUrl}`, 'INVALID_BASE_URL');
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname))) {
      // An API key sent over plain http can be read by anyone on the network path.
      throw new DeadLetterError('DeadLetter: baseUrl must use https (http is allowed for localhost)', 'INSECURE_URL');
    }
    this.timer = setInterval(() => {
      if (this.buffer.length) void this.flush();
    }, this.flushIntervalMs);
    this.timer.unref(); // never keeps the process alive on its own
    if (options.flushOnExit ?? true) process.on('beforeExit', this.onBeforeExit);
  }

  /** Queue an event. Never throws; the event is sent with the next batch. */
  report(event: DeadLetterEvent): void {
    if (!this.enabled) return;
    if (this.closed || this.disabledReason) {
      this.counters.dropped++;
      return;
    }
    if (this.buffer.length >= this.maxBufferSize) {
      this.counters.dropped++;
      this.warnThrottled(
        'overflow',
        `DeadLetter: ${this.maxBufferSize} events are waiting to be sent; dropping new ones`,
      );
      return;
    }
    this.buffer.push(this.prepare(event));
    if (this.buffer.length >= this.maxBatchSize) void this.flush();
  }

  /**
   * Run `fn` as a job and report it: enqueued (first attempt), started, then succeeded or failed with the error.
   * The function's result is returned and its error re-thrown unchanged.
   */
  async track<T>(job: TrackOptions, fn: (ctx: TrackContext) => Promise<T> | T): Promise<T> {
    const { id = randomUUID(), attempt = 1, payload, metadata, willRetry, captureResult, ...rest } = job;
    const ref: JobRef = { ...rest, id };
    if (attempt === 1) this.report({ type: 'job.enqueued', job: ref, payload, metadata });
    this.report({ type: 'job.started', job: ref, attempt });
    const started = performance.now();
    const ctx: TrackContext = {
      jobId: id,
      attempt,
      log: (message, data, level = 'info') => this.report({ type: 'job.log', job: ref, message, data, level }),
    };
    try {
      const result = await fn(ctx);
      this.report({
        type: 'job.succeeded',
        job: ref,
        attempt,
        durationMs: Math.round(performance.now() - started),
        ...(captureResult ? { result } : {}),
      });
      return result;
    } catch (err) {
      this.report({
        type: 'job.failed',
        job: ref,
        attempt,
        durationMs: Math.round(performance.now() - started),
        error: serializeError(err),
        willRetry: typeof willRetry === 'function' ? safeBool(() => willRetry(err)) : (willRetry ?? false),
      });
      throw err;
    }
  }

  /** Send everything buffered now. Resolves when sent, or when the server stayed unreachable after retries. */
  flush(): Promise<void> {
    this.flushing ??= this.drain().finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  /**
   * Stop the timer and send what is left. Waits at most `timeoutMs` (default 10 s); events still unsent after that
   * are counted as dropped. Call it on graceful shutdown, after your workers have stopped.
   */
  async shutdown(timeoutMs = 10_000): Promise<void> {
    if (this.closed) return this.flushing ?? undefined;
    this.closed = true;
    clearInterval(this.timer);
    process.off('beforeExit', this.onBeforeExit);
    if (!this.enabled) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const timedOut = await Promise.race([
      this.flush().then(() => false),
      new Promise<boolean>((resolve) => (timeout = setTimeout(() => resolve(true), timeoutMs))),
    ]);
    clearTimeout(timeout);
    if (timedOut || this.buffer.length) {
      // Cancel the in-flight request and backoff; the interrupted batch returns to the buffer and is counted below.
      this.abort.abort();
      await this.flushing?.catch(() => undefined);
      const lost = this.buffer.length;
      this.counters.dropped += lost;
      this.buffer = [];
      if (lost) this.logger.warn(`DeadLetter: shut down with ${lost} unsent events (server unreachable)`);
    }
  }

  /** Check the API key and connectivity. Throws DeadLetterError with the server's error code on failure. */
  async verify(): Promise<ProjectInfo> {
    const res = await this._request('GET', '/v1/project');
    const body = (await res.json().catch(() => null)) as {
      data?: ProjectInfo;
      error?: { code: string; message: string };
    };
    if (!res.ok || !body?.data) {
      throw new DeadLetterError(
        `DeadLetter: ${body?.error?.message ?? `HTTP ${res.status}`}`,
        body?.error?.code ?? 'HTTP_ERROR',
        res.status,
      );
    }
    return body.data;
  }

  /**
   * Run DeadLetter retries and replays in this process (pull mode): handlers by job name receive the payload.
   *
   *   const agent = dl.agent({ handlers: { 'send-email': (payload) => sendEmail(payload) } }).start();
   *   // on shutdown: await agent.stop(); await dl.shutdown();
   */
  agent(options: AgentOptions): DeadLetterAgent {
    return new DeadLetterAgent(this, options);
  }

  stats(): DeadLetterStats {
    return { buffered: this.buffer.length, ...this.counters };
  }

  // ───────────────────────────── internals ─────────────────────────────

  private prepare(event: DeadLetterEvent): DeadLetterEvent {
    const redact = <V>(v: V): V => (v === undefined ? v : (redactValue(v, { extraKeys: this.redactKeys }) as V));
    const e: DeadLetterEvent = {
      ...event,
      id: event.id ?? randomUUID(),
      timestamp: event.timestamp ?? new Date().toISOString(),
    };
    switch (e.type) {
      case 'job.enqueued':
        return { ...e, payload: redact(e.payload), metadata: redact(e.metadata) };
      case 'job.succeeded':
        return { ...e, result: redact(e.result) };
      case 'job.log':
        return { ...e, message: truncate(redactText(e.message), MESSAGE_MAX), data: redact(e.data) };
      case 'job.failed':
        return {
          ...e,
          error: {
            type: e.error.type || 'Error',
            message: truncate(redactText(e.error.message ?? ''), MESSAGE_MAX),
            ...(e.error.stack ? { stack: truncate(redactText(e.error.stack), STACK_MAX) } : {}),
          },
        };
      default:
        return e;
    }
  }

  private async drain(): Promise<void> {
    while (this.buffer.length && !this.disabledReason && !this.abort.signal.aborted) {
      const batch = this.takeBatch();
      const delivered = await this.send(batch);
      if (!delivered) {
        // Server unreachable even after retries (or shutdown gave up): keep the events, oldest first.
        this.buffer = [...batch, ...this.buffer].slice(0, this.maxBufferSize);
        return;
      }
    }
  }

  private takeBatch(): DeadLetterEvent[] {
    let bytes = 0;
    let count = 0;
    for (const e of this.buffer) {
      const size = Buffer.byteLength(JSON.stringify(e), 'utf8') + 1;
      if (count > 0 && (count >= this.maxBatchSize || bytes + size > this.maxBatchBytes)) break;
      bytes += size;
      count++;
    }
    return this.buffer.splice(0, count);
  }

  /** Returns false only for transient failures that outlasted the retries; everything else is final. */
  private async send(batch: DeadLetterEvent[]): Promise<boolean> {
    const body = JSON.stringify({ events: batch });
    // Same key for every retry of this exact body: if a response is lost, the retry gets the stored answer.
    const idempotencyKey = randomUUID();
    for (let attempt = 0; ; attempt++) {
      let res: Response | undefined;
      try {
        res = await this._request('POST', '/v1/events/batch', body, { headers: { 'idempotency-key': idempotencyKey } });
      } catch (err) {
        if (this.abort.signal.aborted) return false;
        this.logger.debug?.(`DeadLetter: request failed: ${(err as Error).message}`);
      }
      if (res?.ok) {
        const parsed = (await res.json().catch(() => null)) as { data?: { results?: EventResult[] } } | null;
        this.countResults(batch, parsed?.data?.results ?? []);
        return true;
      }
      if (res && !RETRYABLE.has(res.status)) return this.handleFinalStatus(res, batch);

      this.counters.failedRequests++;
      if (attempt >= this.maxRetries) {
        this.warnThrottled(
          'unreachable',
          `DeadLetter: could not deliver events (${res ? `HTTP ${res.status}` : 'network error'}); ` +
            `${batch.length + this.buffer.length} kept in memory, will retry`,
        );
        return false;
      }
      const retryAfter = Number(res?.headers.get('retry-after'));
      const delay =
        Number.isFinite(retryAfter) && retryAfter > 0
          ? Math.min(retryAfter * 1_000, 60_000)
          : Math.max(100, Math.random() * Math.min(30_000, 500 * 2 ** attempt));
      if (!(await this.sleep(delay))) return false;
    }
  }

  private async handleFinalStatus(res: Response, batch: DeadLetterEvent[]): Promise<boolean> {
    const err = ((await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null)?.error;
    const detail = `${err?.code ?? `HTTP ${res.status}`}: ${err?.message ?? res.statusText}`;
    if (res.status === 401 || res.status === 403) {
      // A bad key will not fix itself; stop instead of retrying forever.
      this.disabledReason = detail;
      this.counters.dropped += batch.length + this.buffer.length;
      this.buffer = [];
      this.logger.error(`DeadLetter: reporting disabled (${detail}). Check DEADLETTER_API_KEY and its permissions.`);
      return true;
    }
    if (res.status === 413 && batch.length > 1) {
      // Too big for the server: send smaller batches from now on.
      this.maxBatchBytes = Math.max(4_096, Math.floor(this.maxBatchBytes / 2));
      this.buffer.unshift(...batch);
      return true;
    }
    this.counters.rejected += batch.length;
    this.warnThrottled(`final-${res.status}`, `DeadLetter: ${batch.length} events rejected (${detail})`);
    return true;
  }

  private countResults(batch: DeadLetterEvent[], results: EventResult[]) {
    for (const r of results) {
      if (r.status === 'accepted') this.counters.accepted++;
      else if (r.status === 'duplicate') this.counters.duplicates++;
      else {
        this.counters.rejected++;
        const code = r.error?.code ?? 'REJECTED';
        // Event type and error only: job ids and payloads may contain personal data and never reach logs.
        this.warnThrottled(
          `rejected-${code}`,
          `DeadLetter: ${batch[r.index]?.type ?? 'event'} rejected (${code}): ${r.error?.message ?? ''}`,
        );
      }
    }
  }

  /** @internal Authenticated request to the DeadLetter API (used by the agent). */
  _request(
    method: 'GET' | 'POST',
    path: string,
    body?: string,
    opts: { headers?: Record<string, string>; timeoutMs?: number; signal?: AbortSignal } = {},
  ) {
    return this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.apiKey}`,
        'user-agent': `deadletter-sdk-node/${SDK_VERSION}`,
        accept: 'application/json',
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...opts.headers,
      },
      body,
      signal: AbortSignal.any([
        AbortSignal.timeout(opts.timeoutMs ?? this.timeoutMs),
        this.abort.signal,
        ...(opts.signal ? [opts.signal] : []),
      ]),
    });
  }

  /** Resolves true after `ms`, or false at once if the SDK is being torn down. Keeps the process alive meanwhile. */
  private sleep(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.abort.signal.aborted) return resolve(false);
      const onAbort = () => {
        clearTimeout(t);
        resolve(false);
      };
      const t = setTimeout(() => {
        this.abort.signal.removeEventListener('abort', onAbort);
        resolve(true);
      }, ms);
      this.abort.signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  private warnThrottled(key: string, message: string) {
    const now = Date.now();
    if (now - (this.lastWarned.get(key) ?? 0) < WARN_EVERY_MS) return;
    this.lastWarned.set(key, now);
    this.logger.warn(message);
  }
}

function safeBool(fn: () => boolean): boolean {
  try {
    return Boolean(fn());
  } catch {
    return false;
  }
}
