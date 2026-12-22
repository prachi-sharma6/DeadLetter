/**
 * Captures the screenshots for the product tour on the landing page (src/pages/tour/).
 *
 * It drives the real app like a new user would: signs up, gets an API key, connects an app, then looks at
 * failures, alerts and a retry. Each screenshot is saved as WebP, and the position of the button the tour's
 * cursor clicks is saved next to it, so the cursor always lands on the real button.
 *
 * Run it against a local dev app (npm run dev) with an empty-ish local database:
 *   DATABASE_URL=... npx tsx apps/web/scripts/capture-tour.ts
 * It creates one throwaway account with a random password and deletes it again at the end.
 */
import { randomBytes } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium, type Locator, type Page } from '@playwright/test';
import pg from 'pg';

const ORIGIN = process.env.TOUR_ORIGIN ?? 'http://localhost:4000';
const PUBLIC_ORIGIN = 'https://deadletter.onrender.com';
const OUT = join(dirname(fileURLToPath(import.meta.url)), '../src/pages/tour');
const VIEW = { width: 1200, height: 750 };
const SCALE = 1.5;

const email = `tour-${Date.now().toString(36)}@example.test`;
const password = `${randomBytes(12).toString('base64url')}-Aa9!`;

type Box = { x: number; y: number; w: number; h: number };
const shots: Record<string, { target: Box | null }> = {};

const pct = (n: number, of: number) => Math.round((n / of) * 1000) / 10;

async function boxOf(target: Locator, textOnly: boolean): Promise<Box> {
  await target.scrollIntoViewIfNeeded();
  // Use the words themselves, not the whole row, so the pointer lands on what a person would click.
  const b = await target.evaluate((el, textOnly) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    const own = el.getBoundingClientRect();
    const r = textOnly && text.width > 0 ? text : own;
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  }, textOnly);
  return {
    x: pct(b.x, VIEW.width),
    y: pct(b.y, VIEW.height),
    w: pct(b.width, VIEW.width),
    h: pct(b.height, VIEW.height),
  };
}

/** Saves the viewport as <name>.webp and remembers where `target` (the next click) is. */
async function shot(page: Page, name: string, target?: Locator, textOnly = false) {
  const box = target ? await boxOf(target, textOnly) : null;
  // Show the public address, not the local one, wherever the page prints it.
  await page.evaluate(
    ([from, to]) => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode())
        if (n.textContent?.includes(from)) n.textContent = n.textContent.replaceAll(from, to);
    },
    [ORIGIN, PUBLIC_ORIGIN] as const,
  );
  await page.mouse.move(0, 0);
  await page.waitForTimeout(400); // let transitions and toasts settle
  const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  const webp = await encodeWebp(page, png);
  writeFileSync(join(OUT, `${name}.webp`), webp);
  shots[name] = { target: box };
  console.log(`${name}.webp ${(webp.length / 1024).toFixed(0)} KB`);
}

/** Chromium can encode WebP through a canvas, which saves adding an image library. */
async function encodeWebp(page: Page, png: Buffer): Promise<Buffer> {
  const dataUrl = await page.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d')!.drawImage(img, 0, 0);
    return canvas.toDataURL('image/webp', 0.8);
  }, png.toString('base64'));
  return Buffer.from(dataUrl.split(',')[1]!, 'base64');
}

async function markVerified() {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  try {
    await db.query('UPDATE "User" SET "emailVerifiedAt" = now() WHERE email = $1', [email]);
  } finally {
    await db.end();
  }
}

async function api<T = unknown>(page: Page, method: string, path: string, data?: unknown, key?: string): Promise<T> {
  const res = await page.request.fetch(ORIGIN + path, {
    method,
    data,
    headers: { origin: ORIGIN, ...(key ? { authorization: `Bearer ${key}` } : {}) },
  });
  if (!res.ok()) throw new Error(`${method} ${path}: ${res.status()} ${await res.text()}`);
  return (res.status() === 204 ? null : ((await res.json()) as { data: T }).data) as T;
}

/** Realistic traffic: mostly successful jobs, one email outage and one declined card. */
function events() {
  const ev: unknown[] = [];
  const kinds = [
    ['emails', 'send-receipt'],
    ['payments', 'charge-card'],
    ['sync', 'sync-inventory'],
  ] as const;
  for (let i = 0; i < 42; i++) {
    const [queue, name] = kinds[i % 3]!;
    const job = { id: `job-${1000 + i}`, queue, name, maxAttempts: 3 };
    ev.push({ id: `${job.id}.e`, type: 'job.enqueued', job, payload: { orderId: 1000 + i } });
    ev.push({ id: `${job.id}.s`, type: 'job.succeeded', job, attempt: 1, durationMs: 140 + ((i * 37) % 300) });
  }
  const error = {
    type: 'SmtpError',
    message: 'Connection to smtp.mailer.example timed out after 3000 ms',
    stack:
      'SmtpError: Connection to smtp.mailer.example timed out after 3000 ms\n' +
      '    at Mailer.send (src/mailer.ts:42:11)\n' +
      '    at sendReceipt (src/jobs/send-receipt.ts:18:5)\n' +
      '    at Worker.process (node_modules/bullmq/dist/worker.js:418:20)',
  };
  for (let i = 0; i < 4; i++) {
    const job = { id: `receipt-${2041 + i}`, queue: 'emails', name: 'send-receipt', maxAttempts: 3 };
    ev.push({
      id: `${job.id}.e`,
      type: 'job.enqueued',
      job,
      payload: { orderId: 2041 + i, to: `customer${i}@example.com` },
    });
    for (let a = 1; a <= 3; a++)
      ev.push({ id: `${job.id}.${a}`, type: 'job.failed', job, attempt: a, durationMs: 3000, willRetry: a < 3, error });
  }
  const card = { id: 'charge-3107', queue: 'payments', name: 'charge-card', maxAttempts: 3 };
  ev.push({ id: 'charge-3107.e', type: 'job.enqueued', job: card, payload: { orderId: 3107 } });
  ev.push({
    id: 'charge-3107.1',
    type: 'job.failed',
    job: card,
    attempt: 1,
    durationMs: 640,
    retryable: false,
    error: { type: 'CardDeclined', message: 'Card was declined (insufficient funds)' },
  });
  return ev;
}

/** Plays the DeadLetter agent once: takes the pending retry and reports it as succeeded. */
async function runAgentOnce(page: Page, key: string) {
  type Command = {
    id: string;
    attempt: number;
    eventIdPrefix: string;
    job: { externalId: string; queue: string; name: string };
  };
  const cmds = await api<Command[]>(
    page,
    'GET',
    '/v1/commands?wait=10&max=1&agentId=checkout-worker-1',
    undefined,
    key,
  );
  const cmd = cmds[0];
  if (!cmd) throw new Error('no command for the agent');
  const job = { id: cmd.job.externalId, queue: cmd.job.queue, name: cmd.job.name };
  await api(
    page,
    'POST',
    '/v1/events/batch',
    {
      events: [
        { id: `${cmd.eventIdPrefix}.started`, type: 'job.started', job, attempt: cmd.attempt },
        { id: `${cmd.eventIdPrefix}.succeeded`, type: 'job.succeeded', job, attempt: cmd.attempt, durationMs: 412 },
      ],
    },
    key,
  );
  await api(page, 'POST', `/v1/commands/${cmd.id}/ack?agentId=checkout-worker-1`, { status: 'done' }, key).catch(
    () => undefined,
  );
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: SCALE,
    colorScheme: 'light',
    permissions: ['clipboard-read', 'clipboard-write'],
  });
  await context.addInitScript(() => localStorage.setItem('dl-theme', 'light'));
  const page = await context.newPage();
  let signedUp = false;
  try {
    // 1. Sign up
    await page.goto(`${ORIGIN}/signup`);
    await page.getByLabel('Name').fill('Asha Rao');
    await page.getByLabel('Email').fill('asha@example.com');
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByLabel('Retype password').fill(password);
    const create = page.getByRole('button', { name: 'Create account' });
    await shot(page, 'signup', create);
    await page.getByLabel('Email').fill(email);
    await create.click();
    await page.waitForURL((u) => !u.pathname.startsWith('/signup'));
    signedUp = true;
    await markVerified();

    const me = await api<{ orgs: { id: string }[] }>(page, 'GET', '/api/auth/me');
    const orgId = me.orgs[0]!.id;
    await api(page, 'PATCH', `/api/orgs/${orgId}`, { name: 'Acme' }).catch(() => undefined);
    const project = await api<{ id: string }>(page, 'POST', `/api/orgs/${orgId}/projects`, { name: 'Checkout' });
    const base = `${ORIGIN}/o/${orgId}/p/${project.id}`;

    await page.goto(base);
    await page.getByText('Get started').waitFor();
    await shot(page, 'overview-new', page.getByRole('link', { name: 'API keys', exact: true }).first());

    // 2. API key
    await page.goto(`${base}/keys`);
    const newKey = page.getByRole('button', { name: 'New key' });
    await shot(page, 'keys', newKey);
    await newKey.click();
    const dialog = page.getByRole('dialog', { name: 'New API key' });
    await dialog.getByLabel('Name').fill('production workers');
    const createKey = dialog.getByRole('button', { name: 'Create key' });
    await shot(page, 'keys-new', createKey);
    await createKey.click();
    const reveal = page.getByRole('dialog', { name: 'Copy your API key now' });
    await reveal.waitFor();
    const codeEl = reveal.locator('code').first();
    const key = (await codeEl.textContent())!.trim();
    // Never put even a throwaway key in a public image.
    await codeEl.evaluate((el, prefix) => (el.textContent = `${prefix}${'•'.repeat(32)}`), key.slice(0, 8));
    await shot(page, 'keys-copy', reveal.getByRole('button', { name: /^Copy/ }).first());
    await page.keyboard.press('Escape');

    // 3. Connect your app
    await page.goto(`${base}/docs`);
    const copy = page.getByRole('button', { name: /^Copy/ }).first();
    await shot(page, 'connect', copy);
    await copy.click();
    await shot(page, 'connect-copied');

    const all = events();
    for (let i = 0; i < all.length; i += 100)
      await api(page, 'POST', '/v1/events/batch', { events: all.slice(i, i + 100) }, key);

    // 4. Watch every job
    await page.goto(`${base}/jobs`);
    await page.getByRole('link', { name: 'send-receipt' }).first().waitFor();
    const failedTab = page.getByRole('button', { name: 'Failed', exact: true }).first();
    await shot(page, 'jobs', failedTab);
    await failedTab.click();
    await page.waitForTimeout(600);
    await shot(page, 'jobs-failed', page.getByRole('link', { name: 'send-receipt' }).first());

    // 5. See why it failed
    await page.goto(`${base}/errors`);
    const stack = page.getByText('Sample stack trace').first();
    await shot(page, 'errors', stack, true);
    await stack.click();
    await shot(page, 'errors-open');

    // 6. Get alerts
    await page.goto(`${base}/alerts`);
    const newRule = page.getByRole('button', { name: 'New rule' }).first();
    await shot(page, 'alerts', newRule);
    await newRule.click();
    const ruleDialog = page.getByRole('dialog', { name: 'New alert rule' });
    await ruleDialog.waitFor();
    const emailBox = ruleDialog.getByLabel('Email', { exact: true });
    await shot(page, 'alerts-new', ruleDialog.locator('label').filter({ hasText: /^\s*Email\s*$/ }), true);
    await emailBox.check();
    const createRule = ruleDialog.getByRole('button', { name: 'Create rule' });
    await shot(page, 'alerts-email', createRule);
    await createRule.click();
    await ruleDialog.waitFor({ state: 'hidden' });
    await shot(page, 'alerts-saved');

    // 7. Retry in one click
    await page.goto(`${base}/jobs?q=receipt-2041`);
    await page.getByRole('link', { name: 'send-receipt' }).first().click();
    const retry = page.getByRole('button', { name: 'Retry', exact: true });
    await retry.waitFor();
    await shot(page, 'retry', retry);
    await retry.click();
    await page.getByText('Retry scheduled').waitFor();
    await shot(page, 'retry-waiting');
    await runAgentOnce(page, key);
    await page.getByText('Completed').first().waitFor({ timeout: 15_000 });
    await page
      .getByText('Retry scheduled')
      .waitFor({ state: 'hidden', timeout: 15_000 })
      .catch(() => undefined);
    await shot(page, 'retry-done');

    writeFileSync(
      join(OUT, 'shots.json'),
      `${JSON.stringify({ width: VIEW.width, height: VIEW.height, shots }, null, 2)}\n`,
    );
  } finally {
    if (signedUp) await api(page, 'DELETE', '/api/auth/me', { password }).catch((e) => console.error(e));
    await browser.close();
  }
}

await main();
