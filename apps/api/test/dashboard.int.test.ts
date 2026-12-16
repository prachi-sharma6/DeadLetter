import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, projectWithKey, type TestApp } from './harness';

let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ email: 'disabled' });
});
afterAll(() => t.close());
beforeEach(() => t.reset());

const job = (id: string, queue = 'emails') => ({ id, queue, name: 'send' });

describe('dashboard read APIs', () => {
  it('summarises a project on the overview', async () => {
    const p = await projectWithKey(t);
    const before = (await p.owner.client.get(`/api/projects/${p.project.id}/overview`)).body.data;
    expect(before).toMatchObject({ total: 0, setup: { apiKeys: 1, firstJobAt: null, recoveryMode: 'PULL' } });

    await p.api.post('/v1/events/batch').send({
      events: [
        { type: 'job.succeeded', job: job('a'), attempt: 1 },
        { type: 'job.failed', job: job('b'), attempt: 1, error: { type: 'Timeout', message: 'slow' } },
        {
          type: 'job.failed',
          job: job('c'),
          attempt: 1,
          retryable: false,
          error: { type: 'Timeout', message: 'slow' },
        },
      ],
    });
    const o = (await p.owner.client.get(`/api/projects/${p.project.id}/overview`)).body.data;
    expect(o).toMatchObject({
      total: 3,
      counts: { COMPLETED: 1, DEAD_LETTER: 1, FAILED: 1, QUEUED: 0 },
      last24h: { created: 3, failed: 2, completed: 1 },
      topErrors: [{ title: 'Timeout: slow', occurrences: 2 }],
    });
    expect(o.recentFailures.map((j: { externalId: string }) => j.externalId).sort()).toEqual(['b', 'c']);
    expect(o.setup.firstJobAt).not.toBeNull();
  });

  it('pages through error groups, most recent first', async () => {
    const p = await projectWithKey(t);
    for (let i = 0; i < 3; i++) {
      await p.api.post('/v1/events').send({
        type: 'job.failed',
        job: job(`e${i}`, `q${i}`),
        attempt: 1,
        error: { type: `E${i}`, message: 'boom' },
      });
    }
    const url = `/api/projects/${p.project.id}/error-groups?limit=2`;
    const first = (await p.owner.client.get(url)).body.data;
    expect(first.items.map((g: { errorType: string }) => g.errorType)).toEqual(['E2', 'E1']);
    const second = (await p.owner.client.get(`${url}&cursor=${first.nextCursor}`)).body.data;
    expect(second).toMatchObject({ items: [{ errorType: 'E0', jobs: 1, occurrences: 1 }], nextCursor: null });
  });

  it('lists agents that polled recently', async () => {
    const p = await projectWithKey(t);
    await p.api.get('/v1/commands?wait=0&agentId=billing-1');
    const w = (await p.owner.client.get(`/api/projects/${p.project.id}/workers`)).body.data;
    expect(w.agents).toEqual([{ id: 'billing-1', lastSeenAt: expect.any(String) }]);
  });
});

describe('live updates (Server-Sent Events)', () => {
  let server: Server;
  let base: string;
  beforeAll(async () => {
    server = t.app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise((r) => server.close(r)));

  it('streams a change notice when a job of the project changes', async () => {
    const p = await projectWithKey(t);
    const cookie = (await p.owner.client.get('/api/auth/me')).request.getHeader?.('cookie') as string | undefined;
    const sessionCookie =
      cookie ??
      (
        await p.owner.client
          .post('/api/auth/login')
          .send({ email: p.owner.email, password: 'correct horse battery staple' })
      ).headers['set-cookie']?.[0]?.split(';')[0];
    const ac = new AbortController();
    const res = await fetch(`${base}/api/projects/${p.project.id}/stream`, {
      headers: { cookie: String(sessionCookie) },
      signal: ac.signal,
    });
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    const readUntil = async (needle: string) => {
      const deadline = Date.now() + 5_000;
      while (!text.includes(needle)) {
        if (Date.now() > deadline) throw new Error(`stream never contained ${needle}: ${text}`);
        const { value } = await reader.read();
        text += decoder.decode(value);
      }
    };
    await readUntil('event: ready');
    await p.api.post('/v1/events').send({ type: 'job.enqueued', job: job('live-1') });
    await readUntil('event: change');
    const jobId = (await t.db.job.findFirstOrThrow({ where: { externalId: 'live-1' } })).id;
    expect(text).toContain(jobId);
    ac.abort();
  });

  it('refuses outsiders', async () => {
    const p = await projectWithKey(t);
    const res = await fetch(`${base}/api/projects/${p.project.id}/stream`);
    expect(res.status).toBe(401);
  });
});
