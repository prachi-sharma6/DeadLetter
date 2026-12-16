/**
 * Ingestion load test: realistic job lifecycles sent the way the SDK sends them (batched, flushed every second), at a
 * steady rate, then a check that every job arrived with the right final state. No event may be lost.
 *
 *   npm run load                                   local server at http://localhost:4000, 50 events/s for 120 s
 *   LOAD_URL=https://… LOAD_RATE=50 LOAD_SECONDS=120 npm run load
 *
 * It signs up a throwaway account (random password, never printed), creates a project and an API key, and deletes
 * the account at the end, which removes every job it created. Each job sends 3 events: enqueued, started, then
 * succeeded (90%) or failed permanently (10%).
 */
import { randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const BASE = (process.env.LOAD_URL ?? 'http://localhost:4000').replace(/\/$/, '');
const RATE = Number(process.env.LOAD_RATE ?? 50); // events per second
const SECONDS = Number(process.env.LOAD_SECONDS ?? 120);
const FLUSH_MS = Number(process.env.LOAD_FLUSH_MS ?? 1_000); // the SDK's default flush interval
const MAX_BATCH = 100; // the API's batch limit
const EVENTS_PER_JOB = 3;

let cookie = '';
async function consoleApi<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: { 'content-type': 'application/json', origin: BASE, cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const set = res.headers.getSetCookie().find((c) => c.includes('dl_session'));
  if (set) cookie = set.split(';')[0]!;
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { message: string } };
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${json.error?.message ?? ''}`);
  return json.data as T;
}

const pct = (sorted: number[], p: number) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]! : 0;

async function main() {
  const password = randomBytes(18).toString('base64url');
  const email = `dl-load-${Date.now()}@example.com`;
  await consoleApi('POST', '/auth/signup', { name: 'Load test', email, password });
  try {
    const me = await consoleApi<{ orgs: { id: string }[] }>('GET', '/auth/me');
    const project = await consoleApi<{ id: string }>('POST', `/orgs/${me.orgs[0]!.id}/projects`, { name: 'Load test' });
    const { key } = await consoleApi<{ key: string }>('POST', `/projects/${project.id}/api-keys`, { name: 'load' });
    await run(project.id, key);
  } finally {
    await consoleApi('DELETE', '/auth/me', { password }).then(
      () => console.log('cleanup: throwaway account deleted'),
      (e: Error) => console.error(`cleanup FAILED, delete ${email} by hand: ${e.message}`),
    );
  }
}

async function run(projectId: string, key: string) {
  const runId = Date.now().toString(36);
  const totalEvents = RATE * SECONDS;
  const jobs = Math.floor(totalEvents / EVENTS_PER_JOB);
  const failing = (i: number) => i % 10 === 9;
  // Build every event up front, in lifecycle order per job, interleaved across jobs like a busy worker pool.
  const events: object[] = [];
  const WINDOW = 20; // jobs in flight at once
  for (let base = 0; base < jobs; base += WINDOW) {
    const group = Array.from({ length: Math.min(WINDOW, jobs - base) }, (_, k) => base + k);
    for (let step = 0; step < EVENTS_PER_JOB; step++) {
      for (const i of group) {
        const job = { id: `${runId}-${i}`, queue: `load-${i % 4}`, name: `task-${i % 6}` };
        const id = `${runId}-${i}-${step}`;
        if (step === 0) events.push({ id, type: 'job.enqueued', job, payload: { n: i } });
        else if (step === 1) events.push({ id, type: 'job.started', job, attempt: 1 });
        else if (failing(i))
          events.push({
            id,
            type: 'job.failed',
            job,
            attempt: 1,
            durationMs: 40,
            retryable: false,
            error: { type: 'LoadError', message: `boom ${i}` },
          });
        else events.push({ id, type: 'job.succeeded', job, attempt: 1, durationMs: 25 + (i % 50) });
      }
    }
  }

  console.log(
    `→ ${BASE}: ${RATE} events/s for ${SECONDS} s (${events.length} events, ${jobs} jobs), flushed every ${FLUSH_MS} ms`,
  );
  const latencies: number[] = [];
  const statuses = new Map<number, number>();
  let accepted = 0;
  let rejected = 0;
  let duplicates = 0;
  const inFlight = new Set<Promise<void>>();
  const delivery: number[] = []; // per batch: from the first try until accepted
  const send = async (batch: object[]) => {
    const first = performance.now();
    for (let attempt = 1; ; attempt++) {
      const t0 = performance.now();
      const res = await fetch(`${BASE}/v1/events/batch`, {
        method: 'POST',
        headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
        body: JSON.stringify({ events: batch }),
      }).catch(() => null);
      latencies.push(performance.now() - t0);
      const code = res?.status ?? 0;
      statuses.set(code, (statuses.get(code) ?? 0) + 1);
      if (res?.ok) {
        const d = ((await res.json()) as { data: { accepted: number; rejected: number; duplicates: number } }).data;
        accepted += d.accepted;
        rejected += d.rejected;
        duplicates += d.duplicates;
        delivery.push(performance.now() - first);
        return;
      }
      // Like the SDK: back off and resend the same events (their ids make the resend safe).
      // The SDK keeps unsent events in memory (10,000 by default) and keeps trying; give up only after 10 minutes.
      if (performance.now() - first > 600_000) {
        throw new Error(`batch not accepted within 10 minutes (${attempt} attempts, last status ${code})`);
      }
      const retryAfter = Number(res?.headers.get('retry-after'));
      await new Promise((r) => setTimeout(r, retryAfter > 0 ? retryAfter * 1000 : 500 * attempt));
    }
  };

  // Meanwhile, open the dashboard's overview once a second, as a user would, and time it.
  const dashboard: number[] = [];
  let probing = true;
  const probe = (async () => {
    while (probing) {
      const t0 = performance.now();
      await consoleApi('GET', `/projects/${projectId}/overview`).catch(() => undefined);
      dashboard.push(performance.now() - t0);
      await new Promise((r) => setTimeout(r, 1_000));
    }
  })();

  const start = performance.now();
  const perFlush = Math.max(1, Math.round((RATE * FLUSH_MS) / 1000));
  let sent = 0;
  for (let tick = 0; sent < events.length; tick++) {
    const due = start + tick * FLUSH_MS;
    const wait = due - performance.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    const flush = events.slice(sent, sent + perFlush);
    sent += flush.length;
    for (let i = 0; i < flush.length; i += MAX_BATCH) {
      const p: Promise<void> = send(flush.slice(i, i + MAX_BATCH)).finally(() => inFlight.delete(p));
      inFlight.add(p);
    }
  }
  try {
    await Promise.all(inFlight);
  } finally {
    probing = false; // also on failure, or the timer would keep the process alive
    await probe;
  }
  const elapsed = (performance.now() - start) / 1000;

  latencies.sort((a, b) => a - b);
  delivery.sort((a, b) => a - b);
  console.log(
    `sent ${events.length} events in ${elapsed.toFixed(1)} s = ${(events.length / elapsed).toFixed(1)} events/s`,
  );
  console.log(`responses: ${[...statuses].map(([s, n]) => `${s}×${n}`).join(', ')}`);
  console.log(
    `response time ms (every try): p50 ${pct(latencies, 50).toFixed(0)}, p95 ${pct(latencies, 95).toFixed(0)}, p99 ${pct(latencies, 99).toFixed(0)}, max ${latencies.at(-1)!.toFixed(0)}`,
  );
  console.log(
    `delivery (first try until accepted) ms: p50 ${pct(delivery, 50).toFixed(0)}, p95 ${pct(delivery, 95).toFixed(0)}, max ${delivery.at(-1)!.toFixed(0)}`,
  );
  dashboard.sort((a, b) => a - b);
  console.log(
    `dashboard overview ms while loaded: p50 ${pct(dashboard, 50).toFixed(0)}, p95 ${pct(dashboard, 95).toFixed(0)}, max ${dashboard.at(-1)!.toFixed(0)}`,
  );
  console.log(`events: ${accepted} accepted, ${duplicates} duplicates (resends), ${rejected} rejected`);

  // Verify: every job is stored with the right final state.
  const overview = await consoleApi<{ total: number; counts: Record<string, number> }>(
    'GET',
    `/projects/${projectId}/overview`,
  );
  const expectFailed = Array.from({ length: jobs }, (_, i) => i).filter(failing).length;
  const checks = [
    ['jobs stored', overview.total, jobs],
    ['completed', overview.counts.COMPLETED, jobs - expectFailed],
    ['failed', overview.counts.FAILED, expectFailed],
    ['events accepted', accepted + duplicates, events.length],
    ['events rejected', rejected, 0],
  ] as const;
  let ok = true;
  for (const [what, got, want] of checks) {
    const pass = got === want;
    ok &&= pass;
    console.log(`${pass ? 'ok  ' : 'FAIL'} ${what}: ${got} (expected ${want})`);
  }
  if (!ok) process.exitCode = 1;
  console.log(ok ? 'No events lost.' : 'Mismatch: see FAIL lines above.');
}

void main().catch((e: Error) => {
  console.error(e.message);
  process.exitCode = 1;
});
