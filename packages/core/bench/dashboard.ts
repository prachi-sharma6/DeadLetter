/**
 * Dashboard query benchmark (Phase 6 exit test): seeds a project with 100,000 jobs (plus a 50,000-job neighbour, so
 * every query must filter by project) and times every query the dashboard runs. Fails if any p95 is 300 ms or more.
 *
 *   npm run bench            (DATABASE_URL from .env.test or the environment; that database is wiped first)
 *
 * Seeding is pure SQL (generate_series), so it takes seconds. Rollups are built from the seeded jobs exactly as
 * ingestion would have, one row per (minute, queue, job type).
 */
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createDb } from '@deadletter/db';
import { truncateAllTables } from '@deadletter/db/testing';
import {
  errorGroupTrend,
  getJobDetail,
  listAlertDeliveries,
  listErrorGroups,
  listJobs,
  listNotifications,
  listQueues,
  projectAnalytics,
  projectOverview,
} from '../src';

// Locally from .env.test (like the integration tests); in CI from the workflow env.
if (existsSync('.env.test')) process.loadEnvFile('.env.test');

const JOBS = Number(process.env.BENCH_JOBS ?? 100_000);
const RUNS = Number(process.env.BENCH_RUNS ?? 40);
const BUDGET_MS = 300;

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL is not set');
if (!/dl_test|dl_bench/.test(url)) throw new Error('Refusing to wipe a database whose name is not dl_test or dl_bench');
const db = createDb({ url, poolMax: 5 });

async function seedProject(name: string, jobs: number) {
  const org = await db.organization.create({ data: { name, slug: `${name}-${Date.now()}` } });
  const project = await db.project.create({ data: { orgId: org.id, name, slug: name } });
  const p = project.id;
  await db.$executeRawUnsafe(`
    INSERT INTO "Queue" (id, "projectId", name, "updatedAt")
    SELECT gen_random_uuid(), '${p}', 'queue-' || g, now() FROM generate_series(0, 4) g`);
  await db.$executeRawUnsafe(`
    INSERT INTO "ErrorGroup" (id, "projectId", fingerprint, title, "errorType", "normalizedMessage", "stackSignature",
                              "jobType", "queueName", "sampleMessage", occurrences, "firstSeenAt", "lastSeenAt")
    SELECT gen_random_uuid(), '${p}', 'fp-' || g, 'Error' || g || ': failed <n>', 'Error' || g, 'failed <n>', '',
           'type-' || (g % 10), 'queue-' || (g % 5), 'failed 42', 0, now() - interval '30 days',
           now() - (g || ' minutes')::interval
    FROM generate_series(0, 49) g`);
  // Jobs spread evenly over 30 days, ids time-ordered (UUIDv7) like the real ones.
  await db.$executeRawUnsafe(`
    WITH q AS (SELECT name, id FROM "Queue" WHERE "projectId" = '${p}'),
         eg AS (SELECT fingerprint, id FROM "ErrorGroup" WHERE "projectId" = '${p}'),
         s AS (
           SELECT i, now() - ((${jobs} - i) * (interval '30 days' / ${jobs})) AS ts,
                  CASE WHEN i % 100 < 80 THEN 'COMPLETED' WHEN i % 100 < 87 THEN 'DEAD_LETTER'
                       WHEN i % 100 < 90 THEN 'FAILED' WHEN i % 100 < 94 THEN 'RETRYING'
                       WHEN i % 100 < 97 THEN 'QUEUED' WHEN i % 100 < 99 THEN 'PROCESSING' ELSE 'CANCELLED' END AS st
           FROM generate_series(1, ${jobs}) i)
    INSERT INTO "Job" (id, "projectId", "queueId", "externalId", name, type, status, "attemptCount", "maxAttempts",
                       "errorGroupId", "lastErrorType", "lastErrorMessage", "lastDurationMs", "finishedAt",
                       "createdAt", "updatedAt")
    SELECT bench_uuid7(s.ts), '${p}', q.id, 'job-' || s.i, 'job ' || s.i, 'type-' || (s.i % 10), s.st::"JobStatus",
           CASE WHEN s.st IN ('QUEUED') THEN 0 WHEN s.st IN ('DEAD_LETTER', 'FAILED') THEN 3 ELSE 1 END, 3,
           CASE WHEN s.st IN ('DEAD_LETTER', 'FAILED', 'RETRYING') THEN eg.id END,
           CASE WHEN s.st IN ('DEAD_LETTER', 'FAILED', 'RETRYING') THEN 'Error' || (s.i % 50) END,
           CASE WHEN s.st IN ('DEAD_LETTER', 'FAILED', 'RETRYING') THEN 'failed ' || s.i END,
           50 + (s.i % 400),
           CASE WHEN s.st IN ('COMPLETED', 'DEAD_LETTER', 'FAILED', 'CANCELLED') THEN s.ts + interval '1 second' END,
           s.ts, s.ts + interval '1 second'
    FROM s JOIN q ON q.name = 'queue-' || (s.i % 5) JOIN eg ON eg.fingerprint = 'fp-' || (s.i % 50)`);
  await db.$executeRawUnsafe(`
    INSERT INTO "JobAttempt" (id, "jobId", "attemptNumber", status, trigger, "startedAt", "finishedAt", "durationMs",
                              "errorType", "errorMessage", "errorGroupId")
    SELECT gen_random_uuid(), j.id, n, (CASE WHEN j.status = 'COMPLETED' THEN 'SUCCEEDED' ELSE 'FAILED' END)::"AttemptStatus",
           (CASE WHEN n = 1 THEN 'INITIAL' ELSE 'AUTO_RETRY' END)::"AttemptTrigger", j."createdAt", j."updatedAt",
           j."lastDurationMs", j."lastErrorType", j."lastErrorMessage", j."errorGroupId"
    FROM "Job" j CROSS JOIN LATERAL generate_series(1, GREATEST(j."attemptCount", 0)) n
    WHERE j."projectId" = '${p}'`);
  await db.$executeRawUnsafe(`
    INSERT INTO "JobEvent" (id, "jobId", "projectId", type, message, actor, "createdAt")
    SELECT bench_uuid7(j."createdAt"), j.id, j."projectId", e.type, e.type, 'apikey:bench', j."createdAt"
    FROM "Job" j CROSS JOIN (VALUES ('job.created'), ('attempt.started'), ('attempt.finished')) e(type)
    WHERE j."projectId" = '${p}'`);
  await db.$executeRawUnsafe(`
    UPDATE "ErrorGroup" g SET occurrences = c.n
    FROM (SELECT "errorGroupId" id, count(*) n FROM "JobAttempt" WHERE "errorGroupId" IS NOT NULL GROUP BY 1) c
    WHERE g.id = c.id AND g."projectId" = '${p}'`);
  await db.$executeRawUnsafe(`
    INSERT INTO "JobStatsMinute" ("projectId", bucket, "queueName", "jobType", created, succeeded, failed, retried,
                                  "deadLettered", "durationMsSum", "durationCount")
    SELECT j."projectId", date_trunc('minute', j."createdAt"), q.name, j.type, count(*),
           count(*) FILTER (WHERE j.status = 'COMPLETED'),
           sum(CASE WHEN j.status IN ('DEAD_LETTER', 'FAILED') THEN 3 WHEN j.status = 'RETRYING' THEN 1 ELSE 0 END),
           sum(CASE WHEN j.status IN ('DEAD_LETTER', 'FAILED') THEN 2 WHEN j.status = 'RETRYING' THEN 1 ELSE 0 END),
           count(*) FILTER (WHERE j.status IN ('DEAD_LETTER', 'FAILED')),
           coalesce(sum(j."lastDurationMs") FILTER (WHERE j."finishedAt" IS NOT NULL), 0),
           count(*) FILTER (WHERE j."finishedAt" IS NOT NULL)
    FROM "Job" j JOIN "Queue" q ON q.id = j."queueId"
    WHERE j."projectId" = '${p}'
    GROUP BY 1, 2, 3, 4`);
  await db.$executeRawUnsafe(`
    INSERT INTO "JobStatsHour"
    SELECT "projectId", date_bin('1 hour', bucket, TIMESTAMPTZ '1970-01-01Z'), "queueName", "jobType", sum(created),
           sum(succeeded), sum(failed), sum(retried), sum("deadLettered"), sum("durationMsSum"), sum("durationCount")
    FROM "JobStatsMinute" WHERE "projectId" = '${p}' GROUP BY 1, 2, 3, 4`);
  return project;
}

const pct = (sorted: number[], p: number) =>
  sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;

async function main() {
  const t0 = performance.now();
  await truncateAllTables(db);
  await db.$executeRawUnsafe(`
    CREATE OR REPLACE FUNCTION bench_uuid7(ts timestamptz) RETURNS uuid LANGUAGE sql VOLATILE AS $$
      SELECT encode(set_bit(set_bit(overlay(uuid_send(gen_random_uuid())
        PLACING substring(int8send((extract(epoch FROM ts) * 1000)::bigint) FROM 3) FROM 1 FOR 6), 52, 1), 53, 1), 'hex')::uuid
    $$`);
  try {
    await seedProject('bench', JOBS);
    await seedProject('neighbour', Math.round(JOBS / 2));
  } finally {
    await db.$executeRawUnsafe('DROP FUNCTION IF EXISTS bench_uuid7(timestamptz)');
  }
  await db.$executeRawUnsafe('VACUUM ANALYZE'); // as autovacuum would have: fresh statistics and visibility map
  const project = await db.project.findFirstOrThrow({ where: { slug: 'bench' } });
  const p = project.id;
  const counts = await db.$queryRawUnsafe<Record<string, bigint>[]>(`
    SELECT (SELECT count(*) FROM "Job") jobs, (SELECT count(*) FROM "JobAttempt") attempts,
           (SELECT count(*) FROM "JobEvent") events, (SELECT count(*) FROM "JobStatsMinute") "minute rollups", (SELECT count(*) FROM "JobStatsHour") "hour rollups"`);
  console.log(
    `Seeded in ${((performance.now() - t0) / 1000).toFixed(1)} s:`,
    Object.entries(counts[0]!)
      .map(([k, v]) => `${Number(v).toLocaleString('en')} ${k}`)
      .join(', '),
  );

  const group = await db.errorGroup.findFirstOrThrow({ where: { projectId: p }, orderBy: { occurrences: 'desc' } });
  const page1 = await listJobs(db, p, { limit: 50 });
  const someJob = page1.items[10]!.id;
  const cases: [string, () => Promise<unknown>][] = [
    ['overview', () => projectOverview(db, p)],
    ['jobs: newest', () => listJobs(db, p, { limit: 50 })],
    ['jobs: page 2', () => listJobs(db, p, { limit: 50, cursor: page1.nextCursor! })],
    ['jobs: failed', () => listJobs(db, p, { limit: 50, status: ['FAILED', 'DEAD_LETTER'] })],
    ['jobs: queue + status', () => listJobs(db, p, { limit: 50, queue: 'queue-3', status: ['DEAD_LETTER'] })],
    ['jobs: by error group', () => listJobs(db, p, { limit: 50, errorGroupId: group.id })],
    ['jobs: search', () => listJobs(db, p, { limit: 50, q: 'job-9999' })],
    ['job detail', () => getJobDetail(db, p, someJob)],
    ['error groups', () => listErrorGroups(db, p, { limit: 30 })],
    ['error trend 24h', () => errorGroupTrend(db, p, group.id, '24h')],
    ['error trend 7d', () => errorGroupTrend(db, p, group.id, '7d')],
    ['analytics 1h', () => projectAnalytics(db, p, { range: '1h' })],
    ['analytics 24h', () => projectAnalytics(db, p, { range: '24h' })],
    ['analytics 7d', () => projectAnalytics(db, p, { range: '7d' })],
    ['analytics 30d', () => projectAnalytics(db, p, { range: '30d' })],
    ['analytics 30d, one queue', () => projectAnalytics(db, p, { range: '30d', queue: 'queue-1' })],
    ['queues', () => listQueues(db, p)],
    ['notifications', () => listNotifications(db, p)],
    ['alert deliveries', () => listAlertDeliveries(db, p, { limit: 50 })],
  ];

  const rows: { query: string; p50: string; p95: string; max: string; ok: string }[] = [];
  let failed = 0;
  for (const [name, run] of cases) {
    for (let i = 0; i < 3; i++) await run(); // warm-up (connection, plan cache)
    const times: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      const s = performance.now();
      await run();
      times.push(performance.now() - s);
    }
    times.sort((a, b) => a - b);
    const p95 = pct(times, 95);
    if (p95 >= BUDGET_MS) failed++;
    rows.push({
      query: name,
      p50: pct(times, 50).toFixed(1),
      p95: p95.toFixed(1),
      max: times.at(-1)!.toFixed(1),
      ok: p95 < BUDGET_MS ? 'yes' : 'NO',
    });
  }
  console.table(rows);
  console.log(
    failed ? `${failed} queries over the ${BUDGET_MS} ms p95 budget` : `All queries under ${BUDGET_MS} ms p95.`,
  );
  if (!process.env.BENCH_KEEP) await truncateAllTables(db);
  await db.$disconnect();
  process.exit(failed ? 1 : 0);
}

void main();
