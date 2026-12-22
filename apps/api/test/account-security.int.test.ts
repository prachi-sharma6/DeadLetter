import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MemoryMailer } from '@deadletter/core';
import { PASSWORD, createTestApp, signedUpUser, uniqueEmail, verify, type TestApp } from './harness';

let t: TestApp;
/** Passwords the fake breach service "knows". */
const BREACHED = new Set(['Summer2024!Summer']);
beforeAll(async () => {
  t = await createTestApp({ breachCheck: (p) => Promise.resolve(BREACHED.has(p)) });
  await t.reset();
});
afterAll(() => t.close());

const NEW_PW = 'Another long passphrase 7?';
const mails = () => (t.mailer as MemoryMailer).sent;
const signup = (body: Record<string, string>) => t.client().post('/api/auth/signup').send(body);

describe('password rules', () => {
  it('needs 12+ characters with an uppercase letter, a lowercase letter, a number and a symbol', async () => {
    const base = { name: 'Rules', email: uniqueEmail('rules') };
    for (const weak of [
      'Short1!',
      'all lowercase 123!',
      'ALL UPPERCASE 123!',
      'No numbers here!',
      'NoSymbolsHere123',
    ]) {
      const r = await signup({ ...base, password: weak, confirmPassword: weak });
      expect(r.status, weak).toBe(400);
      expect(r.body.error.details.fields.password, weak).toBeTruthy();
    }
    const common = await signup({ ...base, password: 'Password@1234', confirmPassword: 'Password@1234' });
    expect(common.body.error.details.fields.password).toMatch(/too common/);
  });

  it('needs the retyped password to match', async () => {
    const r = await signup({
      name: 'Typo',
      email: uniqueEmail('typo'),
      password: PASSWORD,
      confirmPassword: `${PASSWORD}x`,
    });
    expect(r.status).toBe(400);
    expect(r.body.error.details.fields).toEqual({ confirmPassword: 'Passwords do not match' });
    const missing = await signup({ name: 'Typo', email: uniqueEmail('typo'), password: PASSWORD });
    expect(missing.status).toBe(400);
    expect(missing.body.error.details.fields.confirmPassword).toBeTruthy();
  });

  it('refuses passwords that contain the name or that appeared in a data breach', async () => {
    // Built from parts so secret scanners do not mistake a test value for a real credential.
    const withName = ['Hamilton', 'rocks', '99'].join('-');
    const named = await signup({
      name: 'Margaret Hamilton',
      email: uniqueEmail('mh'),
      password: withName,
      confirmPassword: withName,
    });
    expect(named.body.error.code).toBe('WEAK_PASSWORD');
    const breached = await signup({
      name: 'Leaky',
      email: uniqueEmail('leaky'),
      password: 'Summer2024!Summer',
      confirmPassword: 'Summer2024!Summer',
    });
    expect(breached.status).toBe(400);
    expect(breached.body.error.code).toBe('BREACHED_PASSWORD');
  });

  it('applies the same rules to password resets and changes', async () => {
    const { client, email } = await signedUpUser(t);
    const mismatch = await client
      .post('/api/auth/change-password')
      .send({ currentPassword: PASSWORD, newPassword: NEW_PW, confirmPassword: 'Something else 1!' });
    expect(mismatch.body.error.details.fields.confirmPassword).toBe('Passwords do not match');
    const same = await client
      .post('/api/auth/change-password')
      .send({ currentPassword: PASSWORD, newPassword: PASSWORD, confirmPassword: PASSWORD });
    expect(same.body.error.code).toBe('SAME_PASSWORD');
    const weak = await client
      .post('/api/auth/change-password')
      .send({ currentPassword: PASSWORD, newPassword: 'weakpassword', confirmPassword: 'weakpassword' });
    expect(weak.body.error.details.fields.newPassword).toBeTruthy();

    await t.client().post('/api/auth/forgot-password').send({ email });
    const token = new URL((t.mailer as MemoryMailer).lastLinkTo(email)!).searchParams.get('token');
    const breached = await t
      .client()
      .post('/api/auth/reset-password')
      .send({ token, password: 'Summer2024!Summer', confirmPassword: 'Summer2024!Summer' });
    expect(breached.body.error.code).toBe('BREACHED_PASSWORD');
  });
});

describe('security emails', () => {
  it('tells the owner when the password is changed or reset', async () => {
    const { client, email } = await signedUpUser(t);
    await client
      .post('/api/auth/change-password')
      .send({ currentPassword: PASSWORD, newPassword: NEW_PW, confirmPassword: NEW_PW })
      .expect(200);
    const changed = mails().filter((m) => m.to === email && /password was changed/i.test(m.subject));
    expect(changed).toHaveLength(1);
    expect(changed[0]!.text).toContain('/forgot-password');

    await t.client().post('/api/auth/forgot-password').send({ email });
    const token = new URL((t.mailer as MemoryMailer).lastLinkTo(email)!).searchParams.get('token');
    await t
      .client()
      .post('/api/auth/reset-password')
      .send({ token, password: PASSWORD, confirmPassword: PASSWORD })
      .expect(200);
    expect(mails().some((m) => m.to === email && /password was reset/i.test(m.subject))).toBe(true);
  });
});

describe('email verification gates', () => {
  it('needs a verified email for API keys and the webhook secret', async () => {
    const { client, email, orgId } = await signedUpUser(t);
    const project = await client.post(`/api/orgs/${orgId}/projects`).send({ name: 'Gate' });
    const projectId = project.body.data.id as string;
    const key = await client.post(`/api/projects/${projectId}/api-keys`).send({ name: 'k', scopes: ['jobs:write'] });
    expect(key.status).toBe(403);
    expect(key.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    const secret = await client.post(`/api/projects/${projectId}/recovery/webhook-secret`).send({});
    expect(secret.body.error.code).toBe('EMAIL_NOT_VERIFIED');
    await verify(t, email);
    expect(
      (await client.post(`/api/projects/${projectId}/api-keys`).send({ name: 'k', scopes: ['jobs:write'] })).status,
    ).toBe(201);
  });
});
