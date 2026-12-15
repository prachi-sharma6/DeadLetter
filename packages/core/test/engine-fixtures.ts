import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PrismaClient } from '@deadletter/db';
import {
  ATTEMPT_TOPIC,
  encryptSecret,
  ingestEvent,
  runDispatchedAttempt,
  type AttemptMessage,
  type ExecutorDeps,
  type IngestContext,
  type RecoveryScope,
} from '../src';
import { createProject } from './fixtures';

export const KEY = Buffer.alloc(32, 7);
export const actor = { label: 'user:test' };

/** A project (pull mode by default) with an ingest context and recovery scope. */
export async function engineProject(db: PrismaClient, mode: 'PULL' | 'PUSH' = 'PULL') {
  const { org, project, queue } = await createProject(db);
  const p = await db.project.update({ where: { id: project.id }, data: { recoveryMode: mode } });
  const scope: RecoveryScope = { project: p, org: { id: org.id, plan: org.plan } };
  const ctx: IngestContext = { projectId: p.id, plan: 'FREE', redactKeys: [], actor: 'apikey:test' };
  return { org, project: p, queue, scope, ctx };
}

let n = 0;
/** A REPORTED job that failed for good after `attempts` attempts (as the customer's runtime would report it). */
export async function failedJob(
  db: PrismaClient,
  ctx: IngestContext,
  opts: { attempts?: number; payload?: unknown } = {},
) {
  const ref = { id: `job-${Date.now()}-${n++}`, queue: 'emails', name: 'send-welcome' };
  await ingestEvent(db, ctx, { type: 'job.enqueued', job: ref, payload: opts.payload ?? { to: 'a@example.com' } });
  const attempts = opts.attempts ?? 1;
  for (let a = 1; a <= attempts; a++) {
    await ingestEvent(db, ctx, {
      type: 'job.failed',
      job: ref,
      attempt: a,
      willRetry: a < attempts,
      error: { type: 'SmtpError', message: 'connection reset' },
    });
  }
  return db.job.findUniqueOrThrow({
    where: { projectId_externalId: { projectId: ctx.projectId, externalId: ref.id } },
  });
}

/** Undelivered attempt messages in the outbox, as the dispatcher would publish them (ignores availableAt). */
export async function pendingDispatches(db: PrismaClient, jobId?: string): Promise<AttemptMessage[]> {
  const rows = await db.outboxMessage.findMany({
    where: { topic: ATTEMPT_TOPIC, dispatchedAt: null },
    orderBy: { id: 'asc' },
  });
  await db.outboxMessage.updateMany({
    where: { id: { in: rows.map((r) => r.id) } },
    data: { dispatchedAt: new Date() },
  });
  return rows.map((r) => r.payload as unknown as AttemptMessage).filter((m) => !jobId || m.jobId === jobId);
}

/** Run every pending dispatch once, like the worker. */
export async function runPending(deps: ExecutorDeps, jobId?: string) {
  const out = [];
  for (const m of await pendingDispatches(deps.db, jobId)) out.push(await runDispatchedAttempt(deps, m));
  return out;
}

export const execDeps = (db: PrismaClient, overrides: Partial<ExecutorDeps> = {}): ExecutorDeps => ({
  db,
  workerId: 'test-worker',
  encryptionKey: KEY,
  webhookTimeoutMs: 2_000,
  allowPrivateNetworks: true,
  isWorkerAlive: () => Promise.resolve(false),
  ...overrides,
});

export interface Delivery {
  headers: IncomingMessage['headers'];
  body: string;
}

/** A local webhook receiver whose answer each test scripts. */
export async function webhookServer(answer: (d: Delivery) => { status: number; body?: string; delayMs?: number }) {
  const deliveries: Delivery[] = [];
  const server: Server = createServer((req, res) => {
    let body = '';
    req.on('data', (c: Buffer) => (body += c.toString()));
    req.on('end', () => {
      const d = { headers: req.headers, body };
      deliveries.push(d);
      const a = answer(d);
      setTimeout(() => {
        res.writeHead(a.status, { 'content-type': 'application/json' });
        res.end(a.body ?? '');
      }, a.delayMs ?? 0);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/hook`;
  return {
    url,
    deliveries,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** Point a push-mode project at a webhook with a known secret. */
export async function configurePush(db: PrismaClient, projectId: string, url: string, secret = 'whsec_test') {
  return db.project.update({
    where: { id: projectId },
    data: { recoveryMode: 'PUSH', webhookUrl: url, webhookSecretEnc: encryptSecret(secret, KEY, projectId) },
  });
}
