import { Prisma } from '@deadletter/db';

/**
 * Per-minute and per-hour counters (JobStatsMinute, JobStatsHour), updated in the same transaction as the event that changes them, so dashboards
 * read small aggregates instead of scanning jobs, and the numbers are exact (no lost or double counts on retries).
 *
 *   created       jobs first seen in that minute
 *   succeeded     jobs that completed
 *   failed        failed attempts (one job can fail several times)
 *   retried       failed attempts that will be retried
 *   deadLettered  final failures: jobs that ended FAILED or DEAD_LETTER
 *   durationMs*   sum and count of finished-attempt durations (average = sum / count)
 */
export interface StatsDelta {
  created?: number;
  succeeded?: number;
  failed?: number;
  retried?: number;
  deadLettered?: number;
  durationMs?: number;
}

export const minuteBucket = (at: Date) => new Date(Math.floor(at.getTime() / 60_000) * 60_000);
export const hourBucket = (at: Date) => new Date(Math.floor(at.getTime() / 3_600_000) * 3_600_000);

/** Minute rows serve short ranges and alert windows; hour rows keep 7- and 30-day charts to a few thousand rows. */
const TIERS = [
  [Prisma.raw('"JobStatsMinute"'), minuteBucket],
  [Prisma.raw('"JobStatsHour"'), hourBucket],
] as const;

export async function addStats(
  tx: Prisma.TransactionClient,
  key: { projectId: string; at: Date; queueName: string; jobType: string },
  d: StatsDelta,
): Promise<void> {
  const created = d.created ?? 0;
  const succeeded = d.succeeded ?? 0;
  const failed = d.failed ?? 0;
  const retried = d.retried ?? 0;
  const deadLettered = d.deadLettered ?? 0;
  const hasDuration = d.durationMs !== undefined;
  if (!created && !succeeded && !failed && !retried && !deadLettered && !hasDuration) return;
  for (const [table, bucketOf] of TIERS) {
    await tx.$executeRaw`
    INSERT INTO ${table} ("projectId", "bucket", "queueName", "jobType", "created", "succeeded", "failed",
                                  "retried", "deadLettered", "durationMsSum", "durationCount")
    VALUES (${key.projectId}::uuid, ${bucketOf(key.at)}, ${key.queueName}, ${key.jobType}, ${created}, ${succeeded},
            ${failed}, ${retried}, ${deadLettered}, ${hasDuration ? d.durationMs! : 0}, ${hasDuration ? 1 : 0})
    ON CONFLICT ("projectId", "bucket", "queueName", "jobType") DO UPDATE SET
      "created" = ${table}."created" + EXCLUDED."created",
      "succeeded" = ${table}."succeeded" + EXCLUDED."succeeded",
      "failed" = ${table}."failed" + EXCLUDED."failed",
      "retried" = ${table}."retried" + EXCLUDED."retried",
      "deadLettered" = ${table}."deadLettered" + EXCLUDED."deadLettered",
      "durationMsSum" = ${table}."durationMsSum" + EXCLUDED."durationMsSum",
      "durationCount" = ${table}."durationCount" + EXCLUDED."durationCount"`;
  }
}
