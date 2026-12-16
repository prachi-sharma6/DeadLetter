/**
 * CPU cost of ingestion per event (the free Render instance has 0.1 CPU, so this bounds its throughput).
 *   npx tsx packages/core/bench/ingest-cpu.ts      (uses DATABASE_URL from .env.test; wipes that database)
 */
import { existsSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { createDb } from '@deadletter/db';
import { truncateAllTables } from '@deadletter/db/testing';
import { ingestBatch } from '../src';

if (existsSync('.env.test')) process.loadEnvFile('.env.test');
const db = createDb({ url: process.env.DATABASE_URL!, poolMax: 5 });
const JOBS = Number(process.env.JOBS ?? 600);

async function main() {
  await truncateAllTables(db);
  const org = await db.organization.create({ data: { name: 'cpu', slug: `cpu-${Date.now()}` } });
  const project = await db.project.create({ data: { orgId: org.id, name: 'cpu', slug: 'cpu' } });
  const ctx = { projectId: project.id, plan: 'FREE' as const, redactKeys: [], actor: 'apikey:cpu' };
  const events: object[] = [];
  for (let i = 0; i < JOBS; i++) {
    const job = { id: `j${i}`, queue: `q${i % 4}`, name: `t${i % 6}` };
    events.push({ id: `${i}-0`, type: 'job.enqueued', job, payload: { n: i } });
    events.push({ id: `${i}-1`, type: 'job.started', job, attempt: 1 });
    events.push(
      i % 10 === 9
        ? {
            id: `${i}-2`,
            type: 'job.failed',
            job,
            attempt: 1,
            retryable: false,
            error: { type: 'E', message: `boom ${i}` },
          }
        : { id: `${i}-2`, type: 'job.succeeded', job, attempt: 1, durationMs: 30 },
    );
  }
  // Warm up on the first half (JIT compilation runs in background threads and would inflate the numbers).
  const half = Math.floor(events.length / 2);
  for (let i = 0; i < half; i += 50) await ingestBatch(db, ctx, events.slice(i, Math.min(i + 50, half)));
  const cpu0 = process.cpuUsage();
  const t0 = performance.now();
  const rest = events.slice(half);
  for (let i = 0; i < rest.length; i += 50) await ingestBatch(db, ctx, rest.slice(i, i + 50));
  const wall = performance.now() - t0;
  const cpu = process.cpuUsage(cpu0);
  const cpuMs = (cpu.user + cpu.system) / 1000;
  console.log(
    `user ${(cpu.user / 1000 / rest.length).toFixed(2)} ms/event, system ${(cpu.system / 1000 / rest.length).toFixed(2)} ms/event`,
  );
  console.log(
    `${rest.length} events: wall ${(wall / rest.length).toFixed(2)} ms/event, CPU ${(cpuMs / rest.length).toFixed(2)} ms/event ` +
      `→ at 0.1 CPU at most ${Math.floor(100 / (cpuMs / rest.length))} events/s`,
  );
  await truncateAllTables(db);
  await db.$disconnect();
}
void main();
