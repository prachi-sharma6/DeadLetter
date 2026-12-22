import { expect, test, type Page } from '@playwright/test';
import { expectAccessible, markVerified, report, runOneCommand, uniqueEmail } from './helpers';

/**
 * The critical paths of the dashboard, in order, as one user: sign up, create a project and key, see reported jobs,
 * retry a dead-lettered job and watch it complete live, replay a job, manage policies, members and settings, and sign
 * out. Every page is checked with axe (WCAG 2.1 A/AA) in light and dark themes.
 */
test.describe.configure({ mode: 'serial' });

const email = uniqueEmail();
const password = 'Correct horse battery staple e2e!';
let page: Page;
let key = '';
let projectUrl = '';
/** Content-Security-Policy violations seen anywhere in the run (the policy must not break any page). */
const cspViolations: string[] = [];

test.beforeAll(async ({ browser }) => {
  page = await (await browser.newContext()).newPage(); // axe needs a page from an explicit context
  page.on('console', (m) => {
    if (m.text().includes('Content Security Policy')) cspViolations.push(`${page.url()}: ${m.text()}`);
  });
});
test.afterAll(async () => {
  await page.context().close();
});

const job = (id: string) => ({ id, queue: 'emails', name: 'send-receipt' });

test('sign-up and sign-in pages are accessible', async () => {
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();
  await expectAccessible(page, 'login');
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page.getByRole('heading', { name: 'Create your account' })).toBeVisible();
  await expectAccessible(page, 'signup');
});

test('signing up shows field errors, then creates the account', async () => {
  await page.getByLabel('Name').fill('E2E User');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText(/still needed: at least 12 characters/i)).toBeVisible();
  await expect(page.getByText('Passwords do not match')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Retype password', { exact: true }).fill(password);
  await expect(page.getByText('Passwords match')).toBeVisible();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('heading', { name: 'Projects' })).toBeVisible();
  await expect(page.getByText('Create your first project')).toBeVisible();
  await expectAccessible(page, 'projects (empty)');
  await markVerified(email);
});

test('creating a project leads to the setup guide', async () => {
  await page.getByRole('button', { name: 'New project' }).click();
  const dialog = page.getByRole('dialog', { name: 'New project' });
  await dialog.getByLabel('Name').fill('Checkout');
  await dialog.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { name: 'Setup & SDK' })).toBeVisible();
  projectUrl = page.url().replace(/\/docs$/, '');
  await expectAccessible(page, 'setup guide');
});

test('an API key is shown once and listed by prefix', async () => {
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'API keys' }).click();
  await page.getByRole('button', { name: 'New key' }).click();
  const dialog = page.getByRole('dialog', { name: 'New API key' });
  await dialog.getByLabel('Name').fill('e2e');
  await dialog.getByRole('button', { name: 'Create key' }).click();
  const shown = page.getByRole('dialog', { name: 'Copy your API key now' });
  key = (await shown.locator('code').textContent())?.trim() ?? '';
  expect(key).toMatch(/^dl_live_[0-9a-f]{12}_/);
  await expectAccessible(page, 'new key dialog');
  await shown.getByRole('button', { name: 'I saved it' }).click();
  await expect(page.getByRole('cell', { name: `${key.slice(0, 20)}_…` })).toBeVisible();
  await expectAccessible(page, 'API keys');
});

test('reported jobs appear on the overview, the jobs list and the job page', async () => {
  await report(page.request, key, [
    { type: 'job.enqueued', job: job('order-ok'), payload: { orderId: 1 } },
    { type: 'job.succeeded', job: job('order-ok'), attempt: 1, durationMs: 40 },
    { type: 'job.enqueued', job: job('order-bad'), payload: { orderId: 2 } },
    {
      type: 'job.failed',
      job: job('order-bad'),
      attempt: 1,
      willRetry: true,
      error: { type: 'SmtpError', message: 'connection reset' },
    },
    {
      type: 'job.failed',
      job: job('order-bad'),
      attempt: 2,
      error: { type: 'SmtpError', message: 'connection reset' },
    },
  ]);
  await page.goto(projectUrl);
  await expect(page.getByRole('heading', { name: 'Checkout' })).toBeVisible();
  await expect(page.getByText('Needs attention')).toBeVisible();
  await expect(page.getByRole('link', { name: /^send-receipt SmtpError/ })).toBeVisible(); // recent failures
  await expect(page.getByRole('link', { name: /^SmtpError: connection reset/ })).toBeVisible(); // top errors
  await expectAccessible(page, 'overview');

  await page.getByRole('link', { name: 'All failed jobs' }).click();
  await expect(page.getByRole('heading', { name: 'Failed jobs' })).toBeVisible();
  await expect(page.getByText('order-bad')).toBeVisible();
  await expect(page.getByText('order-ok')).toHaveCount(0);
  await expectAccessible(page, 'failed jobs');

  await page.getByRole('link', { name: 'send-receipt' }).click();
  await expect(page.getByText('Dead letter').first()).toBeVisible();
  await expect(page.getByText('"orderId": 2')).toBeVisible();
  await expectAccessible(page, 'job detail');
});

test('retrying a dead-lettered job runs it through the agent and the page updates live', async () => {
  await page.getByRole('button', { name: 'Retry' }).click();
  await expect(page.getByText('Retry scheduled')).toBeVisible();
  await expect(
    page.getByRole('status').filter({ hasText: /Attempt 3 is (waiting for your agent|running in your agent)/ }),
  ).toBeVisible();
  await runOneCommand(page.request, key);
  // No reload: the change notice arrives over the live stream and the page refetches.
  await expect(page.getByText('Completed').first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('cell', { name: 'Manual retry' })).toBeVisible();
});

test('attempts can be compared side by side', async () => {
  await page.getByLabel('Compare attempt 1').check();
  await page.getByLabel('Compare attempt 3').check();
  const table = page.getByRole('table', { name: 'Attempt comparison' });
  await expect(table).toBeVisible();
  await expect(table.getByText('Manual retry')).toBeVisible();
});

test('a job can be replayed with a corrected payload', async () => {
  await report(page.request, key, [
    { type: 'job.enqueued', job: job('order-replay'), payload: { orderId: 3 } },
    { type: 'job.failed', job: job('order-replay'), attempt: 1, error: { type: 'Bug', message: 'wrong order' } },
  ]);
  await page.goto(`${projectUrl}/jobs?q=order-replay`);
  await page.getByRole('link', { name: 'send-receipt' }).click();
  await page.getByRole('button', { name: 'Replay' }).click();
  const dialog = page.getByRole('dialog', { name: 'Replay as a new job' });
  await expectAccessible(page, 'replay dialog');
  await dialog.getByLabel('Use a different payload').check();
  await dialog.getByLabel('Payload (JSON)').fill('{ "orderId": 4 }');
  await dialog.getByRole('button', { name: 'Replay' }).click();
  await expect(page.getByText('Run by DeadLetter')).toBeVisible();
  await expect(page.getByText('"orderId": 4')).toBeVisible();
});

test('a retry policy can be created and shows its delays', async () => {
  await page.goto(`${projectUrl}/policies`);
  await page.getByRole('button', { name: 'New policy' }).click();
  const dialog = page.getByRole('dialog', { name: 'New retry policy' });
  await dialog.getByLabel('Name').fill('Emails');
  await dialog.getByLabel('Queue (empty = all)').fill('emails');
  await dialog.getByLabel('Attempts in total').fill('4');
  await dialog.getByLabel('First delay (seconds)').fill('2');
  await expect(dialog.getByText(/2.00 s → 4.00 s → 8.00 s/)).toBeVisible();
  await expectAccessible(page, 'policy form');
  await dialog.getByRole('button', { name: 'Create policy' }).click();
  await expect(page.getByText('Applies to queue “emails”')).toBeVisible();
  await expectAccessible(page, 'policies');
});

test('analytics charts the reported jobs and exports CSV', async () => {
  await page.goto(`${projectUrl}/analytics`);
  await expect(page.getByRole('heading', { name: 'Analytics', exact: true })).toBeVisible();
  await expect(page.getByRole('img', { name: 'Succeeded and failed jobs over time' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'emails' }).first()).toBeVisible();
  await expectAccessible(page, 'analytics');
  await page.getByRole('button', { name: 'Last hour' }).click();
  await expect(page).toHaveURL(/range=1h/);
  const href = await page.getByRole('link', { name: 'Export CSV' }).getAttribute('href');
  const csv = await page.request.get(href!);
  expect(csv.status()).toBe(200);
  expect(await csv.text()).toMatch(/^bucket,created,succeeded,/);
});

test('an alert rule can be created and tested, and the alert reaches the bell', async () => {
  await page.goto(`${projectUrl}/alerts`);
  await expect(page.getByRole('heading', { name: 'Alerts', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'New rule' }).click();
  const dialog = page.getByRole('dialog', { name: 'New alert rule' });
  await dialog.getByLabel('Alert me when').selectOption({ label: 'A job fails' });
  await expect(dialog.getByText('Any job that ends FAILED or DEAD_LETTER.')).toBeVisible();
  await expectAccessible(page, 'alert rule form');
  await dialog.getByRole('button', { name: 'Create rule' }).click();
  await expect(page.getByText('A job fails ·')).toBeVisible();

  await page.getByRole('button', { name: 'Send test of A job fails' }).click();
  const result = page.getByRole('dialog', { name: 'Test of “A job fails”' });
  await expect(result.getByText('sent')).toBeVisible();
  await result.getByRole('button', { name: 'Done' }).click();
  await expect(
    page.getByRole('table', { name: 'Alert deliveries' }).getByText('Test alert: A job fails'),
  ).toBeVisible();
  await expectAccessible(page, 'alerts');

  await page.getByRole('button', { name: /^Alerts, \d+ unread$/ }).click();
  const inbox = page.getByRole('region', { name: 'Recent alerts' });
  await expect(inbox.getByText('Test alert: A job fails')).toBeVisible();
  await expectAccessible(page, 'alert inbox');
  await inbox.getByRole('button', { name: 'Mark all read' }).click();
  await expect(page.getByRole('button', { name: 'Alerts', exact: true })).toBeVisible();
});

test('other project pages render and are accessible', async () => {
  for (const [path, heading] of [
    ['/errors', 'Errors'],
    ['/queues', 'Queues'],
    ['/workers', 'Workers & agents'],
    ['/settings', 'Project settings'],
  ] as const) {
    await page.goto(`${projectUrl}${path}`);
    await expect(page.getByRole('heading', { name: heading, exact: true })).toBeVisible();
    await expectAccessible(page, heading);
  }
});

test('push mode refuses internal webhook addresses', async () => {
  await page.goto(`${projectUrl}/settings`);
  await page.getByLabel(/Push: DeadLetter calls your webhook/).check();
  await page.getByLabel('Webhook URL').fill('https://169.254.169.254/latest');
  await page.getByRole('button', { name: 'Save recovery settings' }).click();
  await expect(page.getByText('The webhook URL must be a public address')).toBeVisible();
});

test('teammates can be invited and the audit log records it', async () => {
  const orgPath = new URL(projectUrl).pathname.split('/p/')[0];
  await page.goto(`${orgPath}/members`);
  await page.getByRole('button', { name: 'Invite' }).click();
  const dialog = page.getByRole('dialog', { name: 'Invite a teammate' });
  await dialog.getByLabel('Email').fill(uniqueEmail());
  await dialog.getByRole('button', { name: 'Send invitation' }).click();
  await expect(dialog.getByText(/emailed an invitation|send this link/)).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByRole('heading', { name: 'Pending invitations' })).toBeVisible();
  await expectAccessible(page, 'members');
  await page.goto(`${orgPath}/audit`);
  await expect(page.getByText('invite.created')).toBeVisible();
  await expectAccessible(page, 'audit log');
});

test('the dark theme is accessible too', async () => {
  await page.goto(projectUrl);
  await page.getByRole('button', { name: 'Dark theme' }).click();
  await expect(page.locator('html')).toHaveClass(/dark/);
  await expectAccessible(page, 'overview (dark)');
  await page.goto(`${projectUrl}/jobs`);
  await expectAccessible(page, 'jobs (dark)');
  await page.goto(`${projectUrl}/analytics`);
  await expect(page.getByRole('img', { name: 'Succeeded and failed jobs over time' })).toBeVisible();
  await expectAccessible(page, 'analytics (dark)');
  await page.getByRole('button', { name: 'Light theme' }).click();
});

test('account page, sign-out, and sign-in back to the same page', async () => {
  await page.goto('/account');
  await expect(page.getByRole('heading', { name: 'Account' })).toBeVisible();
  await expect(page.getByText('This device')).toBeVisible();
  await expectAccessible(page, 'account');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByRole('heading', { name: 'Sign in' })).toBeVisible();

  await page.goto(`${projectUrl}/queues`);
  await expect(page).toHaveURL(/\/login\?next=/);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { name: 'Queues' })).toBeVisible();
});

test('visitors see the landing page and the getting-started guide', async ({ browser }) => {
  const context = await browser.newContext(); // signed out
  const visitor = await context.newPage();
  await visitor.goto('/');
  await expect(visitor.getByRole('heading', { name: /Know why every background job failed/ })).toBeVisible();
  await expectAccessible(visitor, 'landing');

  // The product tour: copies of the real screens, step by step, with controls to move around.
  await visitor.getByRole('link', { name: 'Take the tour' }).click();
  const tour = visitor.locator('#tour');
  await expect(tour.getByRole('heading', { name: 'Take the tour' })).toBeVisible();
  await expect(tour.getByText(/Type your name, your email and a password/)).toBeVisible();
  // Tests run with reduced motion: nothing plays by itself and each step shows its end state at once.
  await expect(tour.getByRole('button', { name: 'Play' })).toHaveCount(0);
  await tour.getByRole('button', { name: /Step 7: Retry/ }).click();
  await expect(tour.getByRole('button', { name: /Step 7: Retry/ })).toHaveAttribute('aria-current', 'step');
  await expect(tour.getByText(/open the job and click Retry/)).toBeVisible();
  await expect(tour.getByRole('button', { name: 'Next step' })).toBeDisabled();
  await tour.getByRole('button', { name: 'Previous step' }).click();
  await expect(tour.getByText(/your team is told the moment a job runs out of retries/)).toBeVisible();
  await expectAccessible(visitor, 'landing tour');

  await visitor.getByRole('link', { name: 'Read the 5-minute guide' }).click();
  await expect(visitor.getByRole('heading', { name: 'Getting started' })).toBeVisible();
  await expectAccessible(visitor, 'getting started');
  await visitor.getByRole('link', { name: 'Sign up', exact: true }).click();
  await expect(visitor).toHaveURL(/\/signup$/);
  await context.close();

  // Signed in, `/` still opens the dashboard.
  await page.goto('/');
  await expect(page).toHaveURL(/\/o\/.+\/p\//);
});

test('the privacy policy and terms are public and accessible', async ({ browser }) => {
  const context = await browser.newContext(); // signed out
  const visitor = await context.newPage();
  await visitor.goto('/privacy');
  await expect(visitor.getByRole('heading', { name: 'Privacy Policy', level: 1 })).toBeVisible();
  await expect(visitor.getByText(/Limited Use requirements/)).toBeVisible();
  await expectAccessible(visitor, 'privacy policy');
  await visitor.getByRole('navigation', { name: 'Legal' }).getByRole('link', { name: 'Terms' }).click();
  await expect(visitor.getByRole('heading', { name: 'Terms of Service', level: 1 })).toBeVisible();
  await expectAccessible(visitor, 'terms');
  // Without a Google client configured, the sign-in page offers no Google button.
  await visitor.goto('/login');
  await expect(visitor.getByRole('link', { name: 'Privacy Policy' })).toBeVisible();
  await expect(visitor.getByRole('link', { name: 'Continue with Google' })).toHaveCount(0);
  await context.close();
});

test('unknown pages show a helpful 404', async () => {
  await page.goto('/o/00000000-0000-7000-8000-000000000000/p/00000000-0000-7000-8000-000000000000/nope');
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible();
});

test('the API reference renders under the same strict policy', async () => {
  await page.goto('/docs/api');
  await expect(page.getByRole('heading', { name: /DeadLetter API/ })).toBeVisible();
  await page.getByRole('button', { name: 'post /events', exact: false }).first().click();
  await expect(page.getByText('Idempotency-Key').first()).toBeVisible();
});

test('no page broke the Content-Security-Policy', () => {
  expect(cspViolations).toEqual([]);
});
