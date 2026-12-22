import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { hotp, totpStep } from '@deadletter/core';
import { PASSWORD, createTestApp, signedUpUser, uniqueEmail, verify, type TestApp } from './harness';

const CLIENT_ID = '1234-test.apps.googleusercontent.com';
let t: TestApp;
beforeAll(async () => {
  t = await createTestApp({ env: { GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: 'test-client-secret' } });
  await t.reset();
});
afterAll(() => t.close());
afterEach(() => vi.unstubAllGlobals());

const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
const idToken = (claims: Record<string, unknown>) => `${b64({ alg: 'RS256' })}.${b64(claims)}.sig`;

/** Answer Google's token endpoint with an ID token built from these claims (and remember what was sent). */
function fakeGoogle(claims: (nonce: string) => Record<string, unknown>, nonce: () => string) {
  const calls: URLSearchParams[] = [];
  vi.stubGlobal('fetch', (url: string, init: { body: string }) => {
    expect(url).toBe('https://oauth2.googleapis.com/token');
    calls.push(new URLSearchParams(init.body));
    return Promise.resolve(new Response(JSON.stringify({ id_token: idToken(claims(nonce())) }), { status: 200 }));
  });
  return calls;
}

/** Go through the whole flow as a browser would; returns the client (with its cookies) and the final redirect. */
async function signInWithGoogle(profile: { sub: string; email: string; verified?: boolean; name?: string }, next = '') {
  const client = t.client();
  const start = await client.get(`/api/auth/google/start${next ? `?next=${encodeURIComponent(next)}` : ''}`);
  expect(start.status).toBe(302);
  const to = new URL(start.headers.location!);
  const calls = fakeGoogle(
    (nonce) => ({
      iss: 'https://accounts.google.com',
      aud: CLIENT_ID,
      exp: Math.floor(Date.now() / 1000) + 600,
      nonce,
      sub: profile.sub,
      email: profile.email,
      email_verified: profile.verified ?? true,
      name: profile.name ?? 'Grace',
    }),
    () => to.searchParams.get('nonce')!,
  );
  const back = await client.get(`/api/auth/google/callback?code=one-time-code&state=${to.searchParams.get('state')}`);
  return { client, start: to, back, calls };
}

describe('Google sign-in', () => {
  it('sends the browser to Google with PKCE, a state and a nonce, and remembers them in a cookie', async () => {
    const res = await t.client().get('/api/auth/google/start?next=/account');
    expect(res.status).toBe(302);
    const to = new URL(res.headers.location!);
    expect(to.origin + to.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(to.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: `${t.config.APP_ORIGIN}/api/auth/google/callback`,
      response_type: 'code',
      scope: 'openid email profile',
      code_challenge_method: 'S256',
    });
    for (const k of ['state', 'nonce', 'code_challenge']) expect(to.searchParams.get(k)!.length).toBeGreaterThan(20);
    expect(String(res.headers['set-cookie'])).toMatch(/dl_google=.*HttpOnly/i);
  });

  it('creates a verified account without a password, with its own organization, and lands on the asked page', async () => {
    const email = uniqueEmail('g-new');
    const { client, back, calls } = await signInWithGoogle({ sub: 'sub-new', email, name: 'Grace Hopper' }, '/account');
    expect(back.status).toBe(302);
    expect(back.headers.location).toBe('/account');
    expect(calls[0]!.get('code_verifier')!.length).toBeGreaterThan(40);
    expect(calls[0]!.get('client_secret')).toBe('test-client-secret');

    const me = await client.get('/api/auth/me');
    expect(me.body.data.user).toMatchObject({ email, name: 'Grace Hopper', emailVerified: true, hasPassword: false });
    expect(me.body.data.user.googleLinked).toBe(true);
    expect(me.body.data.orgs[0]).toMatchObject({ role: 'OWNER', name: "Grace Hopper's workspace" });

    // No password: password sign-in gives the usual answer, never a crash.
    const login = await t.client().post('/api/auth/login').send({ email, password: PASSWORD });
    expect(login.status).toBe(401);

    // Signing in again finds the same account.
    const again = await signInWithGoogle({ sub: 'sub-new', email });
    expect(again.back.headers.location).toBe('/');
    expect(await t.db.user.count({ where: { email } })).toBe(1);
  });

  it('never redirects off-site after sign-in', async () => {
    const { back } = await signInWithGoogle({ sub: 'sub-redirect', email: uniqueEmail('g-r') }, '//evil.example/x');
    expect(back.headers.location).toBe('/');
  });

  it('refuses a callback whose state does not match, or without the flow cookie', async () => {
    const client = t.client();
    await client.get('/api/auth/google/start');
    const bad = await client.get('/api/auth/google/callback?code=x&state=forged');
    expect(bad.headers.location).toBe('/login?google=state_mismatch');
    const noCookie = await t.client().get('/api/auth/google/callback?code=x&state=y');
    expect(noCookie.headers.location).toBe('/login?google=state_mismatch');
    const cancelled = t.client();
    const s = new URL((await cancelled.get('/api/auth/google/start')).headers.location!);
    const c = await cancelled.get(`/api/auth/google/callback?error=access_denied&state=${s.searchParams.get('state')}`);
    expect(c.headers.location).toBe('/login?google=cancelled');
  });

  it('refuses tokens with the wrong audience or nonce, and unverified Google emails', async () => {
    const client = t.client();
    const s = new URL((await client.get('/api/auth/google/start')).headers.location!);
    fakeGoogle(
      () => ({
        iss: 'https://accounts.google.com',
        aud: 'someone-else',
        exp: 9e9,
        nonce: 'n',
        sub: 's',
        email: 'a@b.c',
      }),
      () => '',
    );
    const res = await client.get(`/api/auth/google/callback?code=x&state=${s.searchParams.get('state')}`);
    expect(res.headers.location).toBe('/login?google=invalid_token');

    const unverified = await signInWithGoogle({ sub: 'sub-unv', email: uniqueEmail('g-u'), verified: false });
    expect(unverified.back.headers.location).toBe('/login?google=email_unverified');
  });

  it('links a verified password account and keeps its password', async () => {
    const { email } = await signedUpUser(t);
    await verify(t, email);
    const { client, back } = await signInWithGoogle({ sub: 'sub-verified', email });
    expect(back.headers.location).toBe('/');
    const me = await client.get('/api/auth/me');
    expect(me.body.data.user).toMatchObject({ email, hasPassword: true, googleLinked: true });
    expect((await t.client().post('/api/auth/login').send({ email, password: PASSWORD })).status).toBe(200);
  });

  it('takes over an unverified account for the inbox owner: password removed, other sessions signed out', async () => {
    // Someone registers the address first, without being able to verify it.
    const { client: squatter, email } = await signedUpUser(t);
    expect((await squatter.get('/api/auth/me')).status).toBe(200);

    const owner = await signInWithGoogle({ sub: 'sub-owner', email });
    expect(owner.back.headers.location).toBe('/');
    expect((await owner.client.get('/api/auth/me')).body.data.user).toMatchObject({
      emailVerified: true,
      hasPassword: false,
    });
    expect((await squatter.get('/api/auth/me')).status).toBe(401);
    expect((await t.client().post('/api/auth/login').send({ email, password: PASSWORD })).status).toBe(401);
  });

  it('refuses an email already linked to a different Google account', async () => {
    const email = uniqueEmail('g-two');
    await signInWithGoogle({ sub: 'sub-first', email });
    const second = await signInWithGoogle({ sub: 'sub-second', email });
    expect(second.back.headers.location).toBe('/login?google=account_mismatch');
  });

  it('lets a Google-only account set a first password, and delete itself by typing its email', async () => {
    const email = uniqueEmail('g-pw');
    const { client } = await signInWithGoogle({ sub: 'sub-pw', email });
    const set = await client
      .post('/api/auth/change-password')
      .send({ newPassword: PASSWORD, confirmPassword: PASSWORD });
    expect(set.status).toBe(200);
    expect((await t.client().post('/api/auth/login').send({ email, password: PASSWORD })).status).toBe(200);

    const other = uniqueEmail('g-del');
    const g = await signInWithGoogle({ sub: 'sub-del', email: other });
    const wrong = await g.client.delete('/api/auth/me').send({ password: 'not-my-email@example.test' });
    expect(wrong.status).toBe(400);
    const ok = await g.client.delete('/api/auth/me').send({ password: other.toUpperCase() });
    expect(ok.status).toBe(200);
    expect(await t.db.user.count({ where: { email: other } })).toBe(0);
  });
});

describe('Google sign-in when not configured', () => {
  it('sends the browser back to the sign-in page and tells the dashboard to hide the button', async () => {
    const plain = await createTestApp();
    try {
      const res = await plain.client().get('/api/auth/google/start');
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe('/login?google=unavailable');
      const cfg = await plain.client().get('/api/client-config');
      expect(cfg.body.googleSignIn).toBe(false);
    } finally {
      await plain.close();
    }
    expect((await t.client().get('/api/client-config')).body.googleSignIn).toBe(true);
  });

  it('still asks for the two-step code after Google when two-step sign-in is on', async () => {
    const email = uniqueEmail('g-mfa');
    const first = await signInWithGoogle({ sub: 'sub-mfa', email }, '/account');
    const setup = await first.client.post('/api/auth/mfa/setup').send({});
    const secret = setup.body.data.secret as string;
    await first.client
      .post('/api/auth/mfa/enable')
      .send({ code: hotp(secret, totpStep() - 1) })
      .expect(200);

    const again = await signInWithGoogle({ sub: 'sub-mfa', email }, '/account');
    expect(again.back.headers.location).toBe('/login?mfa=1&next=%2Faccount');
    expect(String(again.back.headers['set-cookie'])).not.toMatch(/dl_session=/);
    expect((await again.client.get('/api/auth/me')).status).toBe(401);
    expect((await again.client.post('/api/auth/login/mfa').send({ code: hotp(secret, totpStep()) })).status).toBe(200);
    expect((await again.client.get('/api/auth/me')).status).toBe(200);
  });
});
