import type { RequestHandler } from 'express';

export interface IngestGateOptions {
  /** Requests processed at once. */
  concurrency: number;
  /** Requests allowed to wait for a slot; more are turned away at once. */
  maxWaiting: number;
  /** A request that waited this long for a slot is turned away. */
  maxWaitMs: number;
  /** Seconds sent in Retry-After when turning a request away. */
  retryAfterSeconds: number;
  /** The error passed on when a request is turned away (a 503). */
  busyError: () => Error;
}

/**
 * Load shedding for ingestion. Reporting shares one small CPU and database pool with the dashboard; without a cap, a
 * flood of events would queue for minutes and freeze the dashboard too. Over the cap, requests get a fast 503 with
 * Retry-After: the SDK keeps the events in memory and sends them again later (they carry ids, so nothing is counted
 * twice), so shedding delays events but never loses them.
 */
export function ingestGate(
  opts: IngestGateOptions,
): RequestHandler & { stats: () => { active: number; waiting: number; shed: number } } {
  let active = 0;
  let shed = 0;
  const waiting: (() => void)[] = [];

  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else active--;
  };

  const handler: RequestHandler = (_req, res, next) => {
    const reject = () => {
      shed++;
      res.setHeader('retry-after', String(opts.retryAfterSeconds));
      next(opts.busyError());
    };
    const run = () => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          release();
        }
      };
      res.once('finish', finish);
      res.once('close', finish);
      next();
    };
    if (active < opts.concurrency) {
      active++;
      run();
      return;
    }
    if (waiting.length >= opts.maxWaiting) return reject();
    const timer = setTimeout(() => {
      const i = waiting.indexOf(start);
      if (i >= 0) waiting.splice(i, 1);
      reject();
    }, opts.maxWaitMs);
    // A slot is handed over directly by release(), so `active` stays counted for the waiter.
    const start = () => {
      clearTimeout(timer);
      if (res.writableEnded || res.destroyed) return release(); // the client went away while waiting
      run();
    };
    waiting.push(start);
  };
  return Object.assign(handler, { stats: () => ({ active, waiting: waiting.length, shed }) });
}
