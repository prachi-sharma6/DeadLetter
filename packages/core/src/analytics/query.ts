import { Prisma, type Db } from '@deadletter/db';
import { NotFoundError } from '../errors';

/**
 * Analytics read from the per-minute rollups (see rollup.ts), grouped into buckets that suit the range, so every
 * query touches at most a few thousand small rows whatever the job volume.
 *
 * Formulas (also shown in the dashboard):
 *   success rate   = succeeded / (succeeded + final failures)       — share of finished jobs that succeeded
 *   retry rate     = retried / failed attempts                       — share of failures that were retried
 *   avg duration   = sum of attempt durations / number of attempts   — finished attempts only
 */
const MINUTES = Prisma.raw('"JobStatsMinute"');
const HOURS = Prisma.raw('"JobStatsHour"');
/** Short ranges read minute rows; 7 and 30 days read hour rows (60× fewer), so no chart sums more than a few thousand. */
export const ANALYTICS_RANGES = {
  '1h': { ms: 3_600_000, bucketMs: 60_000, table: MINUTES },
  '24h': { ms: 86_400_000, bucketMs: 15 * 60_000, table: MINUTES },
  '7d': { ms: 7 * 86_400_000, bucketMs: 3_600_000, table: HOURS },
  '30d': { ms: 30 * 86_400_000, bucketMs: 6 * 3_600_000, table: HOURS },
} as const;
export type AnalyticsRange = keyof typeof ANALYTICS_RANGES;

export interface AnalyticsFilter {
  range: AnalyticsRange;
  queue?: string;
  type?: string;
  now?: Date;
}

interface Row {
  b: Date;
  created: number;
  succeeded: number;
  failed: number;
  retried: number;
  finalFailures: number;
  durationSum: bigint | number;
  durationCount: number;
}

interface Totals {
  created: number;
  succeeded: number;
  failed: number;
  retried: number;
  finalFailures: number;
  durationSum: number;
  durationCount: number;
}

const zero = (): Totals => ({
  created: 0,
  succeeded: 0,
  failed: 0,
  retried: 0,
  finalFailures: 0,
  durationSum: 0,
  durationCount: 0,
});

const rate = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 10_000) / 100 : null);

function summarize(t: Totals) {
  return {
    created: t.created,
    succeeded: t.succeeded,
    failedAttempts: t.failed,
    retried: t.retried,
    finalFailures: t.finalFailures,
    successRate: rate(t.succeeded, t.succeeded + t.finalFailures),
    retryRate: rate(t.retried, t.failed),
    avgDurationMs: t.durationCount ? Math.round(t.durationSum / t.durationCount) : null,
  };
}

const sums = Prisma.sql`
  COALESCE(sum("created"), 0)::int AS "created",
  COALESCE(sum("succeeded"), 0)::int AS "succeeded",
  COALESCE(sum("failed"), 0)::int AS "failed",
  COALESCE(sum("retried"), 0)::int AS "retried",
  COALESCE(sum("deadLettered"), 0)::int AS "finalFailures",
  COALESCE(sum("durationMsSum"), 0)::bigint AS "durationSum",
  COALESCE(sum("durationCount"), 0)::int AS "durationCount"`;

export async function projectAnalytics(db: Db, projectId: string, f: AnalyticsFilter) {
  const now = f.now ?? new Date();
  const r = ANALYTICS_RANGES[f.range];
  // Align bucket edges to the bucket size so charts do not shift as time passes.
  const end = new Date(Math.ceil(now.getTime() / r.bucketMs) * r.bucketMs);
  const since = new Date(end.getTime() - r.ms);
  const where = Prisma.sql`"projectId" = ${projectId}::uuid AND "bucket" >= ${since} AND "bucket" < ${end}
    ${f.queue ? Prisma.sql`AND "queueName" = ${f.queue}` : Prisma.empty}
    ${f.type ? Prisma.sql`AND "jobType" = ${f.type}` : Prisma.empty}`;
  // One pass over the rollups: per time bucket, per queue and per job type at once (GROUPING SETS).
  const all = await db.$queryRaw<(Row & { g: number; name: string | null })[]>`
    SELECT GROUPING("queueName", "jobType") AS "g", COALESCE("queueName", "jobType") AS "name",
           date_bin(${`${r.bucketMs} milliseconds`}::interval, "bucket", TIMESTAMPTZ '1970-01-01Z') AS "b", ${sums}
    FROM ${r.table} WHERE ${where}
    GROUP BY GROUPING SETS ((3), ("queueName"), ("jobType"))`;
  const rows = all.filter((x) => x.g === 3);
  const top = (g: number) =>
    all
      .filter((x): x is Row & { g: number; name: string } => x.g === g && x.name !== null)
      .sort((a, b) => b.created - a.created)
      .slice(0, 20);
  // GROUPING(queue, type): 1 = grouped by queue (type rolled up), 2 = by type, 3 = by time bucket only
  const byQueue = top(1);
  const byType = top(2);

  const toTotals = (x: Row): Totals => ({
    created: x.created,
    succeeded: x.succeeded,
    failed: x.failed,
    retried: x.retried,
    finalFailures: x.finalFailures,
    durationSum: Number(x.durationSum),
    durationCount: x.durationCount,
  });
  // Every bucket of the range is present (zeros where nothing happened), so charts have no gaps.
  const byTime = new Map(rows.map((x) => [x.b.getTime(), toTotals(x)]));
  const series = [];
  const total = zero();
  for (let t = since.getTime(); t < end.getTime(); t += r.bucketMs) {
    const x = byTime.get(t) ?? zero();
    for (const k of Object.keys(total) as (keyof Totals)[]) total[k] += x[k];
    series.push({ bucket: new Date(t).toISOString(), ...summarize(x) });
  }
  return {
    range: f.range,
    bucketMs: r.bucketMs,
    from: since.toISOString(),
    to: end.toISOString(),
    totals: summarize(total),
    series,
    byQueue: byQueue.map((x) => ({ name: x.name, ...summarize(toTotals(x)) })),
    byType: byType.map((x) => ({ name: x.name, ...summarize(toTotals(x)) })),
  };
}

const csvCell = (v: string | number | null | undefined) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Quote when needed; prefix cells that spreadsheets would run as formulas (CSV injection).
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** The time series as CSV (one row per bucket, UTC timestamps). */
export function analyticsCsv(a: Awaited<ReturnType<typeof projectAnalytics>>): string {
  const cols = [
    'bucket',
    'created',
    'succeeded',
    'failedAttempts',
    'retried',
    'finalFailures',
    'successRate',
    'retryRate',
    'avgDurationMs',
  ] as const;
  const lines = [cols.join(',')];
  for (const s of a.series) lines.push(cols.map((c) => csvCell(s[c])).join(','));
  return `${lines.join('\n')}\n`;
}

/** Failures of one error group over time, from attempts (indexed by errorGroupId, finishedAt). */
export async function errorGroupTrend(
  db: Db,
  projectId: string,
  groupId: string,
  range: AnalyticsRange,
  now = new Date(),
) {
  const g = await db.errorGroup.findFirst({ where: { id: groupId, projectId }, select: { id: true } });
  if (!g) throw new NotFoundError('Error group');
  const r = ANALYTICS_RANGES[range];
  const end = new Date(Math.ceil(now.getTime() / r.bucketMs) * r.bucketMs);
  const since = new Date(end.getTime() - r.ms);
  const rows = await db.$queryRaw<{ b: Date; n: number }[]>`
    SELECT to_timestamp(floor(extract(epoch from "finishedAt") * 1000 / ${r.bucketMs}) * ${r.bucketMs} / 1000.0) AS "b",
           count(*)::int AS "n"
    FROM "JobAttempt" WHERE "errorGroupId" = ${groupId}::uuid AND "finishedAt" >= ${since} AND "finishedAt" < ${end}
    GROUP BY 1 ORDER BY 1`;
  const byTime = new Map(rows.map((x) => [x.b.getTime(), x.n]));
  const points = [];
  for (let t = since.getTime(); t < end.getTime(); t += r.bucketMs) {
    points.push({ bucket: new Date(t).toISOString(), count: byTime.get(t) ?? 0 });
  }
  return { range, bucketMs: r.bucketMs, points };
}

/** Failures in the last 24 h and the 24 h before, per group: drives the "new" and "rising" markers. */
export async function errorGroupRecentCounts(db: Db, groupIds: string[], now = new Date()) {
  if (!groupIds.length) return new Map<string, { last24h: number; prev24h: number }>();
  const day = 86_400_000;
  const rows = await db.$queryRaw<{ id: string; last24h: number; prev24h: number }[]>`
    SELECT "errorGroupId" AS "id",
           count(*) FILTER (WHERE "finishedAt" >= ${new Date(now.getTime() - day)})::int AS "last24h",
           count(*) FILTER (WHERE "finishedAt" < ${new Date(now.getTime() - day)})::int AS "prev24h"
    FROM "JobAttempt"
    WHERE "errorGroupId" IN (${Prisma.join(groupIds.map((id) => Prisma.sql`${id}::uuid`))})
      AND "finishedAt" >= ${new Date(now.getTime() - 2 * day)}
    GROUP BY 1`;
  return new Map(rows.map((r) => [r.id, { last24h: r.last24h, prev24h: r.prev24h }]));
}
