import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { hotp, totpStep, type MemoryMailer } from '@deadletter/core';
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

/** Turn two-step sign-in on for a fresh user; returns the secret and recovery codes. */
async function withTwoStep() {
  const u = await signedUpUser(t);
  const wrongPw = await u.client.post('/api/auth/mfa/setup').send({ password: 'not it' });
  expect(wrongPw.body.error.code).toBe('WRONG_PASSWORD');
  const setup = await u.client.post('/api/auth/mfa/setup').send({ password: PASSWORD });
  expect(setup.status).toBe(200);
  expect(setup.headers['cache-control']).toBe('no-store');
  const secret = setup.body.data.secret as string;
  expect(setup.body.data.otpauthUrl).toMatch(/^otpauth:\/\/totp\/DeadLetter(:|%3A)/);
  const bad = await u.client.post('/api/auth/mfa/enable').send({ code: '000000' });
  expect(bad.body.error.code).toBe('WRONG_CODE');
  // The enabling code uses the previous step, so the current one is still fresh for the next sign-in.
  const enabled = await u.client.post('/api/auth/mfa/enable').send({ code: hotp(secret, totpStep() - 1) });
  expect(enabled.status).toBe(200);
  const recoveryCodes = enabled.body.data.recoveryCodes as string[];
  expect(recoveryCodes).toHaveLength(10);
  expect(new Set(recoveryCodes).size).toBe(10);
  return { ...u, secret, recoveryCodes };
}

describe('two-step sign-in', () => {
  it('turns on with a password and a first code, stores the secret encrypted, and emails the owner', async () => {
    const { client, user, email, secret } = await withTwoStep();
    const stored = await t.db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored.mfaEnabledAt).not.toBeNull();
    expect(stored.mfaSecret).toMatch(/^v1\./);
    expect(stored.mfaSecret).not.toContain(secret);
    expect(await t.db.mfaRecoveryCode.count({ where: { userId: user.id } })).toBe(10);
    expect((await client.get('/api/auth/mfa')).body.data).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
    expect((await client.get('/api/auth/me')).body.data.user.mfaEnabled).toBe(true);
    expect(mails().some((m) => m.to === email && /two-step sign-in is on/i.test(m.subject))).toBe(true);
  });

  it('asks for the code after the password; no session until then; a code works only once', async () => {
    const { email, secret } = await withTwoStep();
    const browser = t.client();
    const first = await browser.post('/api/auth/login').send({ email, password: PASSWORD });
    expect(first.status).toBe(200);
    expect(first.body.data).toEqual({ mfaRequired: true });
    expect(String(first.headers['set-cookie'])).not.toMatch(/dl_session=/);
    expect(String(first.headers['set-cookie'])).toMatch(/dl_mfa=.*HttpOnly/i);
    expect((await browser.get('/api/auth/me')).status).toBe(401);

    const wrong = await browser.post('/api/auth/login/mfa').send({ code: '123456' });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error.details.attemptsLeft).toBe(4);

    const code = hotp(secret, totpStep());
    const ok = await browser.post('/api/auth/login/mfa').send({ code });
    expect(ok.status).toBe(200);
    expect(String(ok.headers['set-cookie'])).toMatch(/dl_session=/);
    expect((await browser.get('/api/auth/me')).status).toBe(200);

    // The same code again, on another device, is refused (replay).
    const other = t.client();
    await other.post('/api/auth/login').send({ email, password: PASSWORD });
    expect((await other.post('/api/auth/login/mfa').send({ code })).body.error.code).toBe('WRONG_CODE');
  });

  it('ends the attempt after 5 wrong codes, and has no way around the challenge cookie', async () => {
    const { email, secret } = await withTwoStep();
    const browser = t.client();
    await browser.post('/api/auth/login').send({ email, password: PASSWORD });
    for (let i = 0; i < 4; i++) await browser.post('/api/auth/login/mfa').send({ code: '111111' });
    const fifth = await browser.post('/api/auth/login/mfa').send({ code: '111111' });
    expect(fifth.status).toBe(401);
    expect((await browser.post('/api/auth/login/mfa').send({ code: hotp(secret, totpStep()) })).status).toBe(401);
    // Without the cookie (another browser) a correct code alone does nothing.
    expect(
      (
        await t
          .client()
          .post('/api/auth/login/mfa')
          .send({ code: hotp(secret, totpStep()) })
      ).status,
    ).toBe(401);
  });

  it('accepts each recovery code once, counts what is left, and emails the owner', async () => {
    const { email, recoveryCodes } = await withTwoStep();
    const browser = t.client();
    await browser.post('/api/auth/login').send({ email, password: PASSWORD });
    const used = await browser.post('/api/auth/login/mfa').send({ code: recoveryCodes[0]!.toUpperCase() });
    expect(used.status).toBe(200);
    expect(used.body.data).toMatchObject({ usedRecoveryCode: true, recoveryCodesLeft: 9 });
    expect(mails().some((m) => m.to === email && /recovery code was used/i.test(m.subject))).toBe(true);

    const again = t.client();
    await again.post('/api/auth/login').send({ email, password: PASSWORD });
    expect((await again.post('/api/auth/login/mfa').send({ code: recoveryCodes[0] })).status).toBe(400);
  });

  it('needs the password and a code to turn off, to make new recovery codes and to delete the account', async () => {
    const { client, user, secret, recoveryCodes } = await withTwoStep();
    const noCode = await client.post('/api/auth/mfa/disable').send({ password: PASSWORD, code: '000000' });
    expect(noCode.body.error.code).toBe('WRONG_CODE');

    const fresh = await client
      .post('/api/auth/mfa/recovery-codes')
      .send({ password: PASSWORD, code: recoveryCodes[1] });
    expect(fresh.status).toBe(200);
    expect(fresh.body.data.recoveryCodes).toHaveLength(10);
    // The old codes stopped working.
    expect(
      (await client.post('/api/auth/mfa/disable').send({ password: PASSWORD, code: recoveryCodes[2] })).status,
    ).toBe(400);

    const del = await client.delete('/api/auth/me').send({ password: PASSWORD });
    expect(del.body.error.code).toBe('WRONG_CODE');

    const off = await client.post('/api/auth/mfa/disable').send({ password: PASSWORD, code: hotp(secret, totpStep()) });
    expect(off.status).toBe(200);
    const stored = await t.db.user.findUniqueOrThrow({ where: { id: user.id } });
    expect(stored).toMatchObject({ mfaSecret: null, mfaEnabledAt: null });
    expect(await t.db.mfaRecoveryCode.count({ where: { userId: user.id } })).toBe(0);
  });
});
