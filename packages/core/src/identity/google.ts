import { createHash, randomBytes } from 'node:crypto';
import { isUniqueViolation, type User } from '@deadletter/db';
import { userActor, writeAudit } from '../audit';
import { DomainError } from '../errors';
import { createSession, revokeOtherSessions, type SessionMeta } from './sessions';
import { makeSlug } from './slug';
import { createLoginChallenge } from './mfa';
import { notifySecurityEvent, type IdentityDeps } from './users';

/**
 * "Sign in with Google" (OpenID Connect, authorization code flow with PKCE). The browser goes to Google, Google sends
 * it back to our callback with a one-time code, and the server swaps that code for an ID token directly with Google
 * over TLS, authenticated with the client secret. Because the token comes straight from Google's token endpoint (never
 * through the browser), its signature does not need checking (OpenID Connect Core 3.1.3.7); its issuer, audience,
 * expiry and nonce are still checked. Only the basic `openid email profile` scopes are requested.
 */

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_S = 120;

export interface GoogleClient {
  clientId: string;
  clientSecret: string;
  /** Must match an "Authorized redirect URI" of the OAuth client exactly, e.g. https://x.onrender.com/api/auth/google/callback */
  redirectUri: string;
}

/** What the browser must remember between leaving for Google and coming back (kept in a short-lived cookie). */
export interface GoogleFlowState {
  state: string;
  nonce: string;
  verifier: string;
  /** Where to go after signing in (a path on this site). */
  next: string;
}

export class GoogleSignInError extends DomainError {
  constructor(
    /** Short reason, also used in the `?error=` of the redirect back to the sign-in page. */
    public readonly reason:
      'cancelled' | 'state_mismatch' | 'exchange_failed' | 'invalid_token' | 'email_unverified' | 'account_mismatch',
    message: string,
  ) {
    super('GOOGLE_SIGN_IN_FAILED', 400, message);
  }
}

const b64url = (buf: Buffer) => buf.toString('base64url');

/** Only same-site paths are allowed as the place to land after sign-in (no `//evil.example` or full URLs). */
export function safeNextPath(next: unknown): string {
  if (typeof next !== 'string' || next.length > 500) return '/';
  if (!next.startsWith('/') || next.startsWith('//') || next.startsWith('/\\') || /[\r\n]/.test(next)) return '/';
  return next;
}

/** Start the flow: the URL to send the browser to, and the values to remember until the callback. */
export function startGoogleSignIn(client: GoogleClient, next: unknown): { url: string; flow: GoogleFlowState } {
  const flow: GoogleFlowState = {
    state: b64url(randomBytes(24)),
    nonce: b64url(randomBytes(24)),
    verifier: b64url(randomBytes(48)),
    next: safeNextPath(next),
  };
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: client.redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state: flow.state,
    nonce: flow.nonce,
    code_challenge: b64url(createHash('sha256').update(flow.verifier).digest()),
    code_challenge_method: 'S256',
    prompt: 'select_account',
  }).toString();
  return { url: url.toString(), flow };
}

export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
}

/** Read the claims of an ID token received directly from Google's token endpoint, and check them. */
export function readGoogleIdToken(idToken: string, client: GoogleClient, nonce: string, now = Date.now()) {
  const part = idToken.split('.')[1];
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(Buffer.from(part ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    throw new GoogleSignInError('invalid_token', 'Google sent an unreadable sign-in token');
  }
  const aud = claims.aud;
  const audOk = aud === client.clientId || (Array.isArray(aud) && aud.includes(client.clientId));
  const exp = typeof claims.exp === 'number' ? claims.exp : 0;
  if (
    !ISSUERS.has(String(claims.iss)) ||
    !audOk ||
    exp * 1000 < now - CLOCK_SKEW_S * 1000 ||
    claims.nonce !== nonce ||
    typeof claims.sub !== 'string' ||
    !claims.sub ||
    typeof claims.email !== 'string'
  ) {
    throw new GoogleSignInError('invalid_token', 'The sign-in token from Google did not check out');
  }
  const email = claims.email.trim().toLowerCase();
  const name = (typeof claims.name === 'string' && claims.name.trim()) || email.split('@')[0] || 'New user';
  return {
    sub: claims.sub,
    email,
    emailVerified: claims.email_verified === true || claims.email_verified === 'true',
    name: name.slice(0, 80),
  } satisfies GoogleProfile;
}

/** Swap the one-time code for the user's Google profile. */
export async function finishGoogleSignIn(
  client: GoogleClient,
  flow: GoogleFlowState,
  query: { code?: unknown; state?: unknown; error?: unknown },
  fetchImpl: typeof fetch = fetch,
): Promise<GoogleProfile> {
  if (query.error) throw new GoogleSignInError('cancelled', 'Google sign-in was cancelled');
  if (typeof query.state !== 'string' || query.state !== flow.state) {
    throw new GoogleSignInError('state_mismatch', 'The sign-in attempt expired or came from somewhere else');
  }
  if (typeof query.code !== 'string' || !query.code || query.code.length > 2048) {
    throw new GoogleSignInError('exchange_failed', 'Google did not send a sign-in code');
  }
  let idToken: unknown;
  try {
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
      body: new URLSearchParams({
        code: query.code,
        client_id: client.clientId,
        client_secret: client.clientSecret,
        redirect_uri: client.redirectUri,
        grant_type: 'authorization_code',
        code_verifier: flow.verifier,
      }).toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`token endpoint answered ${res.status}`);
    idToken = ((await res.json()) as { id_token?: unknown }).id_token;
  } catch {
    throw new GoogleSignInError('exchange_failed', 'Could not finish signing in with Google. Please try again.');
  }
  if (typeof idToken !== 'string') throw new GoogleSignInError('invalid_token', 'Google sent no sign-in token');
  return readGoogleIdToken(idToken, client, flow.nonce);
}

/**
 * Sign in (or sign up) with a Google profile:
 *  1. A user already linked to this Google account signs in.
 *  2. Otherwise Google must vouch for the email address. A user with that email is linked to the Google account.
 *     If that account's email was never verified, someone else may have registered it first, so its password is
 *     removed and its other sessions are signed out: from now on only the inbox owner gets in.
 *  3. Otherwise a new account (with its own organization) is created, already verified, without a password.
 */
export async function signInWithGoogle(
  deps: IdentityDeps,
  profile: GoogleProfile,
  meta: SessionMeta & { requestId?: string } = {},
) {
  const auditMeta = { requestId: meta.requestId, ip: meta.ip };
  let user = await deps.db.user.findUnique({ where: { googleSub: profile.sub } });
  let created = false;
  let linked = false;
  if (!user) {
    if (!profile.emailVerified) {
      throw new GoogleSignInError('email_unverified', 'Your Google account email is not verified yet');
    }
    const existing = await deps.db.user.findUnique({ where: { email: profile.email } });
    if (existing) {
      if (existing.googleSub && existing.googleSub !== profile.sub) {
        throw new GoogleSignInError('account_mismatch', 'This email is linked to a different Google account');
      }
      const unverified = existing.emailVerifiedAt === null;
      user = await deps.db.$transaction(async (tx) => {
        const u = await tx.user.update({
          where: { id: existing.id },
          data: {
            googleSub: profile.sub,
            emailVerifiedAt: existing.emailVerifiedAt ?? new Date(),
            ...(unverified ? { passwordHash: null } : {}),
          },
        });
        const revoked = unverified ? await revokeOtherSessions(tx, u.id) : 0;
        await writeAudit(tx, userActor(u.id, auditMeta), {
          action: 'user.google_linked',
          targetType: 'user',
          targetId: u.id,
          metadata: { passwordRemoved: unverified, revokedSessions: revoked },
        });
        return u;
      });
      linked = true;
    } else {
      try {
        user = await deps.db.$transaction(async (tx) => {
          const u: User = await tx.user.create({
            data: {
              email: profile.email,
              name: profile.name,
              passwordHash: null,
              googleSub: profile.sub,
              emailVerifiedAt: new Date(),
            },
          });
          const org = await tx.organization.create({
            data: { name: `${profile.name}'s workspace`, slug: makeSlug(profile.name) },
          });
          await tx.membership.create({ data: { orgId: org.id, userId: u.id, role: 'OWNER' } });
          await writeAudit(tx, userActor(u.id, auditMeta), {
            action: 'user.signed_up',
            orgId: org.id,
            targetType: 'user',
            targetId: u.id,
            metadata: { method: 'google' },
          });
          return u;
        });
        created = true;
      } catch (err) {
        // Two sign-ins racing for the same new account: the other one won, so this one just signs in.
        if (!isUniqueViolation(err)) throw err;
        user = await deps.db.user.findUnique({ where: { googleSub: profile.sub } });
        if (!user) throw err;
      }
    }
  }
  if (linked) await notifySecurityEvent(deps, user, 'google_linked', meta);
  if (user.mfaEnabledAt) {
    // Google proved the identity; two-step sign-in still asks for the authenticator code.
    const challengeToken = await createLoginChallenge(deps.db, user.id, 'google');
    await writeAudit(deps.db, userActor(user.id, auditMeta), {
      action: 'user.mfa_challenged',
      targetType: 'user',
      targetId: user.id,
      metadata: { method: 'google' },
    });
    return { user, created, mfaRequired: true as const, challengeToken };
  }
  const { token, session } = await createSession(deps.db, user.id, meta);
  await writeAudit(deps.db, userActor(user.id, auditMeta), {
    action: 'user.logged_in',
    targetType: 'session',
    targetId: session.id,
    metadata: { method: 'google' },
  });
  return { user, created, mfaRequired: false as const, sessionToken: token, sessionId: session.id };
}
