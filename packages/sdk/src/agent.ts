import { hostname } from 'node:os';
import { serializeError, type DeadLetter } from './client';
import type { JobRef } from './types';

/** A command leased from DeadLetter: one attempt to run in this process. */
export interface AgentCommand {
  id: string;
  attempt: number;
  trigger: 'INITIAL' | 'AUTO_RETRY' | 'MANUAL_RETRY' | 'REPLAY';
  leaseUntil: string;
  job: { id: string; externalId: string; queue: string; name: string; type: string; maxAttempts: number };
  payload: unknown;
  metadata: Record<string, unknown>;
  eventIdPrefix: string;
}

export interface AgentContext {
  job: AgentCommand['job'];
  attempt: number;
  /** Why this attempt runs: a manual retry, a replay, an automatic retry, or a job submitted to DeadLetter. */
  trigger: AgentCommand['trigger'];
  metadata: Record<string, unknown>;
  /** Add a line to the job's timeline. */
  log(message: string, data?: Record<string, unknown>, level?: 'info' | 'warn' | 'error'): void;
  /** Aborted if the lease is lost (the job was cancelled, or this agent could not renew it in time). */
  signal: AbortSignal;
}

/**
 * Return this from a handler that passed the job to your own queue instead of running it (e.g. BullMQ `job.retry()`):
 * the attempt's start and result are then reported by that queue's instrumentation, not by the agent. Return it
 * promptly (within 2 seconds) and without logging, or the agent will already have reported the start too.
 */
export const HANDED_OFF: unique symbol = Symbol.for('deadletter.handedOff') as never;

/** How long a handler may run before the agent reports the attempt as started (see `HANDED_OFF`). */
export const START_GRACE_MS = 2_000;

export type AgentHandler = (payload: unknown, ctx: AgentContext) => unknown;

export interface AgentOptions {
  /** Handlers by job name. `'*'` catches every other name. */
  handlers: Record<string, AgentHandler>;
  /** Shown in the dashboard. Default `<hostname>:<pid>`. */
  agentId?: string;
  /** Commands run at once. Default 1. */
  concurrency?: number;
  /** Long-poll duration in seconds (max 25). Default 20. */
  waitSeconds?: number;
  /** How often a running command's lease is renewed. Default 20 s (leases last 60 s). */
  leaseRenewMs?: number;
}

/**
 * Pull-mode agent: runs DeadLetter retries and replays inside your process, so recovery works behind firewalls with no
 * inbound webhook. It long-polls for commands, runs the matching handler, reports the attempt like `track()` does,
 * renews the lease while working, and acknowledges. If the process dies, the lease expires and the command returns to
 * the queue for another agent.
 */
export class DeadLetterAgent {
  private stopped = false;
  private loop: Promise<void> | null = null;
  private readonly inFlight = new Set<Promise<void>>();
  private readonly pollAbort = new AbortController();
  readonly agentId: string;

  constructor(
    private readonly dl: DeadLetter,
    private readonly options: AgentOptions,
  ) {
    this.agentId = (options.agentId ?? `${hostname()}:${process.pid}`).replace(/[^A-Za-z0-9._:@-]/g, '_').slice(0, 100);
  }

  /** Start polling in the background. Call `stop()` on shutdown. */
  start(): this {
    this.loop ??= this.run();
    return this;
  }

  /** Stop polling, wait for running handlers to finish, and send their results. */
  async stop(): Promise<void> {
    this.stopped = true;
    this.pollAbort.abort();
    await this.loop?.catch(() => undefined);
    await Promise.allSettled([...this.inFlight]);
    await this.dl.flush();
  }

  private get concurrency() {
    return Math.max(1, this.options.concurrency ?? 1);
  }

  private async run() {
    let backoff = 1_000;
    while (!this.stopped) {
      if (this.inFlight.size >= this.concurrency) {
        await Promise.race(this.inFlight);
        continue;
      }
      try {
        const commands = await this.poll(this.concurrency - this.inFlight.size);
        backoff = 1_000;
        for (const c of commands) {
          const p: Promise<void> = this.execute(c).finally(() => this.inFlight.delete(p));
          this.inFlight.add(p);
        }
      } catch (err) {
        if (this.stopped) break;
        this.dl.logger.warn(`DeadLetter agent: polling failed (${(err as Error).message}); retrying`);
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  private async poll(max: number): Promise<AgentCommand[]> {
    const wait = Math.min(25, Math.max(0, this.options.waitSeconds ?? 20));
    const qs = new URLSearchParams({ wait: String(wait), max: String(max), agentId: this.agentId });
    const res = await this.dl._request('GET', `/v1/commands?${qs.toString()}`, undefined, {
      timeoutMs: (wait + 15) * 1_000,
      signal: this.pollAbort.signal,
    });
    const body = (await res.json().catch(() => null)) as { data?: AgentCommand[]; error?: { message: string } } | null;
    if (!res.ok) throw new Error(body?.error?.message ?? `HTTP ${res.status}`);
    return body?.data ?? [];
  }

  private async ack(cmd: AgentCommand, body: Record<string, unknown>): Promise<boolean> {
    const res = await this.dl._request(
      'POST',
      `/v1/commands/${cmd.id}/ack?agentId=${encodeURIComponent(this.agentId)}`,
      JSON.stringify(body),
    );
    return res.ok;
  }

  private async execute(cmd: AgentCommand) {
    const ref: JobRef = { id: cmd.job.externalId, queue: cmd.job.queue, name: cmd.job.name, type: cmd.job.type };
    const handler = this.options.handlers[cmd.job.name] ?? this.options.handlers['*'];
    if (!handler) {
      await this.ack(cmd, {
        status: 'failed',
        permanent: true,
        error: { type: 'NoHandler', message: `No agent handler is registered for "${cmd.job.name}"` },
      }).catch(() => undefined);
      return;
    }
    const lease = new AbortController();
    const renew = setInterval(() => {
      this.ack(cmd, { status: 'running' })
        .then((ok) => {
          if (!ok) lease.abort(); // lease lost: the job was cancelled or handed to another agent
        })
        .catch(() => undefined); // transient; the next renewal tries again
    }, this.options.leaseRenewMs ?? 20_000);
    const id = (suffix: string) => `${cmd.eventIdPrefix}.${suffix}`;
    // A handler that hands the job to its own queue returns within milliseconds, and that queue's instrumentation
    // reports the attempt's start itself; reporting it here too would show the attempt starting twice. So the start is
    // reported once the handler shows it runs the job here: it logs, settles without handing off, or is still running
    // after START_GRACE_MS. It always carries the real start time.
    const startedAt = new Date().toISOString();
    let startReported = false;
    const reportStart = () => {
      if (startReported) return;
      startReported = true;
      clearTimeout(startTimer);
      this.dl.report({
        id: id('started'),
        type: 'job.started',
        timestamp: startedAt,
        job: ref,
        attempt: cmd.attempt,
        workerId: this.agentId,
      });
    };
    const startTimer = setTimeout(reportStart, START_GRACE_MS);
    const ctx: AgentContext = {
      job: cmd.job,
      attempt: cmd.attempt,
      trigger: cmd.trigger,
      metadata: cmd.metadata,
      signal: lease.signal,
      log: (message, data, level = 'info') => {
        reportStart(); // a log line belongs after the start in the timeline
        this.dl.report({ type: 'job.log', job: ref, message, data, level });
      },
    };
    try {
      const started = performance.now();
      let handedOff = false;
      try {
        handedOff = (await handler(cmd.payload, ctx)) === HANDED_OFF;
        if (!handedOff) {
          reportStart();
          this.dl.report({
            id: id('succeeded'),
            type: 'job.succeeded',
            job: ref,
            attempt: cmd.attempt,
            durationMs: Math.round(performance.now() - started),
          });
        }
      } catch (err) {
        // DeadLetter's retry policy decides what happens next; the agent only reports what happened.
        reportStart();
        this.dl.report({
          id: id('failed'),
          type: 'job.failed',
          job: ref,
          attempt: cmd.attempt,
          durationMs: Math.round(performance.now() - started),
          error: serializeError(err),
        });
      }
      await this.dl.flush(); // the result must reach DeadLetter before the command is acknowledged
      await this.ack(cmd, { status: 'done', ...(handedOff ? { handedOff: true } : {}) });
    } catch (err) {
      this.dl.logger.warn(`DeadLetter agent: command for "${cmd.job.name}" failed: ${(err as Error).message}`);
      await this.ack(cmd, { status: 'failed', error: serializeError(err) }).catch(() => undefined);
    } finally {
      clearInterval(renew);
      clearTimeout(startTimer);
    }
  }
}

/** The parts of a BullMQ `Queue` the retry helper uses. */
export interface BullQueueLike {
  getJob(
    id: string,
  ): Promise<{ getState(): Promise<string>; retry(state?: 'failed' | 'completed'): Promise<void> } | undefined | null>;
}

/**
 * Agent handler for jobs reported by `instrumentBullMQ`: retries the original BullMQ job in place (same data, same id),
 * so your processor runs it and the instrumentation reports the attempt. When the original is no longer in Redis, the
 * optional `fallback` handler runs the job from its stored payload instead.
 */
export function bullmqRetryHandler(queue: BullQueueLike, fallback?: AgentHandler): AgentHandler {
  return async (payload, ctx) => {
    const id = ctx.metadata.bullmqJobId;
    const job = typeof id === 'string' ? await queue.getJob(id) : undefined;
    const state = job ? await job.getState() : 'missing';
    if (job && (state === 'failed' || state === 'completed')) {
      await job.retry(state); // BullMQ runs it again; instrumentBullMQ reports the attempt
      return HANDED_OFF;
    }
    if (!fallback) {
      const where = state === 'missing' ? 'no longer in Redis' : state;
      throw new Error(`The original BullMQ job is ${where}; register a fallback handler`);
    }
    return fallback(payload, ctx);
  };
}
