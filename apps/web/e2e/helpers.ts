import AxeBuilder from '@axe-core/playwright';
import { expect, type APIRequestContext, type Page } from '@playwright/test';
import pg from 'pg';

/** Run axe (WCAG 2 A/AA) on the current page and fail on any violation, listing what and where. */
export async function expectAccessible(page: Page, label: string) {
  const result = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const summary = result.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.help} → ${v.nodes
        .map((n) => n.target.join(' '))
        .slice(0, 3)
        .join(', ')}`,
  );
  expect(summary, `accessibility violations on ${label}`).toEqual([]);
}

/** Email delivery is not part of these tests: mark the account verified directly in the test database. */
export async function markVerified(email: string) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query('UPDATE "User" SET "emailVerifiedAt" = now() WHERE email = $1', [email]);
  } finally {
    await client.end();
  }
}

export const uniqueEmail = () =>
  `e2e-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}@example.test`;

/** Report job events through the public API, like the SDK does. */
export async function report(request: APIRequestContext, key: string, events: unknown[]) {
  const res = await request.post('/v1/events/batch', {
    headers: { authorization: `Bearer ${key}` },
    data: { events },
  });
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { data: { rejected: number } };
  expect(body.data.rejected).toBe(0);
}

/** A minimal pull agent: lease one command, report the attempt as succeeded, acknowledge. */
export async function runOneCommand(request: APIRequestContext, key: string) {
  const headers = { authorization: `Bearer ${key}` };
  const leased = await request.get('/v1/commands?wait=10&max=1&agentId=e2e-agent', { headers });
  const [cmd] = (
    (await leased.json()) as {
      data: {
        id: string;
        attempt: number;
        eventIdPrefix: string;
        job: { externalId: string; queue: string; name: string };
      }[];
    }
  ).data;
  expect(cmd, 'a command for the agent').toBeDefined();
  const job = { id: cmd!.job.externalId, queue: cmd!.job.queue, name: cmd!.job.name };
  await report(request, key, [
    { id: `${cmd!.eventIdPrefix}.started`, type: 'job.started', job, attempt: cmd!.attempt },
    { id: `${cmd!.eventIdPrefix}.succeeded`, type: 'job.succeeded', job, attempt: cmd!.attempt },
  ]);
  const ack = await request.post(`/v1/commands/${cmd!.id}/ack?agentId=e2e-agent`, {
    headers,
    data: { status: 'done' },
  });
  expect(ack.ok()).toBe(true);
}
