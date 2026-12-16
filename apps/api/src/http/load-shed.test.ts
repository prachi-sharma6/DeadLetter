import { describe, expect, it } from 'vitest';
import express, { type ErrorRequestHandler } from 'express';
import request from 'supertest';
import { ingestGate } from './load-shed';

/** A tiny app whose handler waits until released, so tests control how long each request holds its slot. */
function setup(opts: { concurrency: number; maxWaiting: number; maxWaitMs?: number }) {
  const gate = ingestGate({
    maxWaitMs: 1_000,
    retryAfterSeconds: 5,
    busyError: () => Object.assign(new Error('busy'), { status: 503 }),
    ...opts,
  });
  const pending: (() => void)[] = [];
  const app = express();
  app.post('/work', gate, (_req, res) => {
    pending.push(() => res.json({ ok: true }));
  });
  const onError: ErrorRequestHandler = (err: { status: number }, _req, res, _next) => {
    res.status(err.status).json({ error: { code: 'BUSY' } });
  };
  app.use(onError);
  const server = app.listen(0);
  const waitFor = async (n: number) => {
    while (pending.length < n) await new Promise((r) => setTimeout(r, 5));
  };
  return { gate, server, pending, waitFor };
}

describe('ingestGate', () => {
  it('runs up to the limit, queues a few, and turns the rest away with 503 + Retry-After', async () => {
    const { gate, server, pending, waitFor } = setup({ concurrency: 2, maxWaiting: 1 });
    try {
      const reqs = [0, 1, 2].map(() =>
        request(server)
          .post('/work')
          .then((r) => r),
      );
      await waitFor(2);
      // The third request may reach the server a moment after the first two started.
      await expect.poll(() => gate.stats()).toMatchObject({ active: 2, waiting: 1 });
      const rejected = await request(server).post('/work');
      expect(rejected.status).toBe(503);
      expect(rejected.headers['retry-after']).toBe('5');

      pending.shift()!(); // one finishes: the waiting request takes its slot
      await waitFor(2);
      pending.splice(0).forEach((done) => done());
      const done = await Promise.all(reqs);
      expect(done.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(gate.stats()).toEqual({ active: 0, waiting: 0, shed: 1 });
    } finally {
      server.close();
    }
  });

  it('turns a request away after it waited too long, and frees the slot of a client that hung up', async () => {
    const { gate, server, pending, waitFor } = setup({ concurrency: 1, maxWaiting: 5, maxWaitMs: 50 });
    try {
      const first = request(server)
        .post('/work')
        .then((r) => r);
      await waitFor(1);
      const late = await request(server).post('/work');
      expect(late.status).toBe(503);
      pending.shift()!();
      expect((await first).status).toBe(200);

      // A client that aborts while being processed still releases its slot.
      const aborted = request(server).post('/work').timeout(30);
      await expect(aborted).rejects.toThrow();
      await expect.poll(() => gate.stats().active).toBe(0);
      pending.splice(0); // its handler never answers; nothing more to release
    } finally {
      server.close();
    }
  });
});
