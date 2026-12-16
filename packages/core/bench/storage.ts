/**
 * Database bytes per stored job, measured on realistic data, to check retention against the storage budget.
 *   npx tsx packages/core/bench/storage.ts     (uses DATABASE_URL from .env.test; wipes that database)
 * Each job: enqueued with a ~300-byte payload, started, then succeeded with a small result (90%) or failed with an
 * error and a 1.5 KB stack trace (10%): 3 events, 1 attempt, payload, rollups.
 */
import { existsSync } from 'node:fs';
import { createDb } from '@deadletter/db';
import { truncateAllTables } from '@deadletter/db/testing';
import { PLAN_LIMITS } from '@deadletter/shared';
import { ingestBatch } from '../src';

if (existsSync('.env.test')) process.loadEnvFile('.env.test');
const db = createDb({ url: process.env.DATABASE_URL!, poolMax: 5 });
const JOBS = Number(process.env.JOBS ?? 5_000);
const BUDGET_MB = 500; // Supabase free plan

const tableBytes = async () =>
  db.$queryRaw<{ table: string; bytes: bigint }[]>`
    SELECT c.relname AS table, pg_total_relation_size(c.oid) AS bytes
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 2 DESC`;

async function main() {
  await truncateAllTables(db);
  const org = await db.organization.create({ data: { name: 'storage', slug: `storage-${Date.now()}` } });
  const project = await db.project.create({ data: { orgId: org.id, name: 'storage', slug: 'storage' } });
  const ctx = { projectId: project.id, plan: 'FREE' as const, redactKeys: [], actor: 'apikey:storage' };
  await db.$executeRawUnsafe('VACUUM ANALYZE');
  const before = new Map((await tableBytes()).map((r) => [r.table, Number(r.bytes)]));

  const stack = Array.from(
    { length: 20 },
    (_, i) => `    at handler${i} (/app/src/jobs/send-email.ts:${40 + i}:13)`,
  ).join('\n');
  for (let start = 0; start < JOBS; start += 100) {
    const events: object[] = [];
    for (let i = start; i < Math.min(JOBS, start + 100); i++) {
      const job = { id: `emails:${i}:${Date.now()}`, queue: `queue-${i % 5}`, name: `send-${i % 8}` };
      const payload = {
        to: `user${i}@example.com`,
        template: 'welcome',
        locale: 'en',
        vars: { name: `User ${i}`, plan: 'free', ref: 'x'.repeat(150) },
      };
      events.push({ id: `${i}-q`, type: 'job.enqueued', job, payload, metadata: { tenant: `t${i % 50}` } });
      events.push({ id: `${i}-s`, type: 'job.started', job, attempt: 1, workerId: `worker-${i % 4}` });
      events.push(
        i % 10 === 9
          ? {
              id: `${i}-f`,
              type: 'job.failed',
              job,
              attempt: 1,
              durationMs: 900,
              retryable: false,
              error: {
                type: 'SmtpError',
                message: `550 mailbox unavailable for user${i}@example.com`,
                stack: `SmtpError: 550\n${stack}`,
              },
            }
          : {
              id: `${i}-d`,
              type: 'job.succeeded',
              job,
              attempt: 1,
              durationMs: 120,
              result: { messageId: `<${i}@mail.example.com>` },
            },
      );
    }
    await ingestBatch(db, ctx, events);
  }
  await db.$executeRawUnsafe('VACUUM ANALYZE');
  const after = await tableBytes();
  let total = 0;
  const rows: string[] = [];
  for (const r of after) {
    const delta = Number(r.bytes) - (before.get(r.table) ?? 0);
    total += delta;
    if (delta > 0) rows.push(`${r.table.padEnd(18)} ${(delta / JOBS).toFixed(0).padStart(6)} B/job`);
  }
  const perJob = total / JOBS;
  const perProject = PLAN_LIMITS.FREE.jobsPerProjectPerDay * PLAN_LIMITS.FREE.retentionDays;
  console.log(rows.join('\n'));
  console.log(`total: ${perJob.toFixed(0)} bytes per job (${JOBS} jobs)`);
  console.log(
    `a project at its daily limit every day keeps ${perProject} jobs (${PLAN_LIMITS.FREE.retentionDays}-day retention) = ` +
      `${((perJob * perProject) / 1e6).toFixed(0)} MB; ${BUDGET_MB} MB holds ${Math.floor((BUDGET_MB * 1e6) / perJob).toLocaleString('en')} jobs ` +
      `= ${((BUDGET_MB * 1e6) / perJob / perProject).toFixed(1)} projects at their limit`,
  );
  await truncateAllTables(db);
  await db.$disconnect();
}
void main();
