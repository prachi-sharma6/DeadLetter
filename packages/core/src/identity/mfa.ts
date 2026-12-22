import { randomBytes } from 'node:crypto';
import type { Db, User } from '@deadletter/db';
import { writeAudit, userActor, type Actor } from '../audit';
import { BadRequestError, DomainError, InvalidStateError, UnauthenticatedError } from '../errors';
import { decryptSecret, encryptSecret } from '../recovery/crypto';
import { burnPasswordCheck, hashToken, newToken, verifyPassword } from './crypto';
import { createSession, type SessionMeta } from './sessions';
import { newTotpSecret, totpUri, verifyTotp } from './totp';
import { notifySecurityEvent, type IdentityDeps } from './users';

/**
 * Two-step sign-in with an authenticator app (TOTP), plus 10 single-use recovery codes for when the phone is lost.
 *
 *  - The secret is encrypted at rest (AES-256-GCM, APP_ENCRYPTION_KEY, bound to the user id).
 *  - Turning it on needs the password and a first working code; turning it off, or making new recovery codes, needs
 *    the password and a current code. Accounts without a password (Google only) prove themselves with the code.
 *  - Sign-in: a correct password (or Google) creates a short "login challenge" instead of a session; the browser
 *    keeps its token in an HttpOnly cookie and trades it, with a code, for the session. 5 wrong codes end it.
 */
export const RECOVERY_CODE_COUNT = 10;
const CHALLENGE_TTL_MS = 10 * 60_000;
const CHALLENGE_MAX_ATTEMPTS = 5;

export class MfaUnavailableError extends DomainError {
  constructor() {
    super('MFA_UNAVAILABLE', 503, 'Two-step sign-in is not available on this server (no encryption key is set)');
  }
}

const owner = (userId: string) => `mfa:${userId}`;

function requireKey(deps: IdentityDeps): Buffer {
  if (!deps.encryptionKey) throw new MfaUnavailableError();
  return deps.encryptionKey;
}

/** Recovery codes look like `k7p2m-x9q4z`: 50 random bits each, easy to read out and type. */
function newRecoveryCode(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
  const bytes = randomBytes(10);
  const chars = [...bytes].map((b) => alphabet[b % alphabet.length]!).join('');
  return `${chars.slice(0, 5)}-${chars.slice(5)}`;
}
const normalizeRecoveryCode = (code: string) => code.replace(/[\s-]/g, '').toLowerCase();

async function replaceRecoveryCodes(db: Db, userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await db.mfaRecoveryCode.deleteMany({ where: { userId } });
  await db.mfaRecoveryCode.createMany({
    data: codes.map((c) => ({ userId, codeHash: hashToken(normalizeRecoveryCode(c)) })),
  });
  return codes;
}

export const recoveryCodesLeft = (db: Db, userId: string): Promise<number> =>
  db.mfaRecoveryCode.count({ where: { userId, usedAt: null } });

/**
 * Check an authenticator code (6 digits) or a recovery code, and use it up: the code's time step is remembered so it
 * cannot be replayed, and a recovery code is marked used. Returns how it matched, or null.
 */
export async function verifySecondFactor(
  deps: IdentityDeps,
  user: User,
  rawCode: string,
): Promise<'totp' | 'recovery' | null> {
  const code = normalizeRecoveryCode(rawCode);
  if (!user.mfaSecret) return null;
  if (/^\d{6}$/.test(code)) {
    const secret = decryptSecret(user.mfaSecret, requireKey(deps), owner(user.id));
    const step = verifyTotp(secret, code, { lastUsedStep: user.mfaLastUsedStep });
    if (step === null) return null;
    // Conditional update: two requests racing with the same code cannot both win.
    const won = await deps.db.user.updateMany({
      where: {
        id: user.id,
        OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }],
      },
      data: { mfaLastUsedStep: step },
    });
    return won.count === 1 ? 'totp' : null;
  }
  if (code.length !== 10) return null;
  const used = await deps.db.mfaRecoveryCode.updateMany({
    where: { userId: user.id, codeHash: hashToken(code), usedAt: null },
    data: { usedAt: new Date() },
  });
  return used.count === 1 ? 'recovery' : null;
}

/** Password re-check for sensitive changes. Accounts without a password skip it (the code is their proof). */
async function confirmPassword(user: User, password: string) {
  if (user.passwordHash === null) return;
  if (!(await verifyPassword(user.passwordHash, password))) {
    throw new BadRequestError('WRONG_PASSWORD', 'Incorrect password', { fields: { password: 'Incorrect password' } });
  }
}

const wrongCode = () =>
  new BadRequestError('WRONG_CODE', 'That code is incorrect or expired. Use the newest code from the app.', {
    fields: { code: 'Incorrect or expired code' },
  });

// ───────────────────────────── turning it on and off ─────────────────────────────

/** Step 1: make a secret for the authenticator app to scan. Nothing changes for sign-in until step 2. */
export async function startMfaSetup(deps: IdentityDeps, actor: Actor, password: string) {
  const key = requireKey(deps);
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: actor.userId } });
  if (user.mfaEnabledAt) throw new InvalidStateError('Two-step sign-in is already on');
  await confirmPassword(user, password);
  const secret = newTotpSecret();
  await deps.db.user.update({
    where: { id: user.id },
    data: { mfaPendingSecret: encryptSecret(secret, key, owner(user.id)) },
  });
  return { secret, otpauthUrl: totpUri(secret, user.email) };
}

/** Step 2: the first code from the app proves it is set up; two-step sign-in turns on and recovery codes are made. */
export async function enableMfa(deps: IdentityDeps, actor: Actor, code: string, meta: { ip?: string } = {}) {
  const key = requireKey(deps);
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: actor.userId } });
  if (user.mfaEnabledAt) throw new InvalidStateError('Two-step sign-in is already on');
  if (!user.mfaPendingSecret) throw new InvalidStateError('Start the setup again');
  const secret = decryptSecret(user.mfaPendingSecret, key, owner(user.id));
  const step = verifyTotp(secret, code);
  if (step === null) throw wrongCode();
  const recoveryCodes = await deps.db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: {
        mfaSecret: user.mfaPendingSecret,
        mfaPendingSecret: null,
        mfaEnabledAt: new Date(),
        mfaLastUsedStep: step,
      },
    });
    const codes = await replaceRecoveryCodes(tx, user.id);
    await writeAudit(tx, actor, { action: 'user.mfa_enabled', targetType: 'user', targetId: user.id });
    return codes;
  });
  await notifySecurityEvent(deps, user, 'mfa_enabled', meta);
  return { recoveryCodes };
}

export async function disableMfa(
  deps: IdentityDeps,
  actor: Actor,
  input: { password: string; code: string },
  meta: { ip?: string } = {},
) {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: actor.userId } });
  if (!user.mfaEnabledAt) throw new InvalidStateError('Two-step sign-in is already off');
  await confirmPassword(user, input.password);
  if (!(await verifySecondFactor(deps, user, input.code))) throw wrongCode();
  await deps.db.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: user.id },
      data: { mfaSecret: null, mfaPendingSecret: null, mfaEnabledAt: null, mfaLastUsedStep: null },
    });
    await tx.mfaRecoveryCode.deleteMany({ where: { userId: user.id } });
    await writeAudit(tx, actor, { action: 'user.mfa_disabled', targetType: 'user', targetId: user.id });
  });
  await notifySecurityEvent(deps, user, 'mfa_disabled', meta);
}

export async function regenerateRecoveryCodes(
  deps: IdentityDeps,
  actor: Actor,
  input: { password: string; code: string },
  meta: { ip?: string } = {},
) {
  const user = await deps.db.user.findUniqueOrThrow({ where: { id: actor.userId } });
  if (!user.mfaEnabledAt) throw new InvalidStateError('Turn on two-step sign-in first');
  await confirmPassword(user, input.password);
  if (!(await verifySecondFactor(deps, user, input.code))) throw wrongCode();
  const recoveryCodes = await deps.db.$transaction(async (tx) => {
    const codes = await replaceRecoveryCodes(tx, user.id);
    await writeAudit(tx, actor, {
      action: 'user.mfa_recovery_codes_regenerated',
      targetType: 'user',
      targetId: user.id,
    });
    return codes;
  });
  await notifySecurityEvent(deps, user, 'recovery_codes_regenerated', meta);
  return { recoveryCodes };
}

// ───────────────────────────── signing in ─────────────────────────────

/** After a correct password (or Google), start the "enter your code" step. Returns the token for the cookie. */
export async function createLoginChallenge(db: Db, userId: string, method: 'password' | 'google'): Promise<string> {
  const token = newToken();
  // One pending challenge per user is enough; older ones end.
  await db.loginChallenge.updateMany({ where: { userId, usedAt: null }, data: { usedAt: new Date() } });
  await db.loginChallenge.create({
    data: { userId, method, tokenHash: hashToken(token), expiresAt: new Date(Date.now() + CHALLENGE_TTL_MS) },
  });
  return token;
}

const challengeExpired = () =>
  new UnauthenticatedError('Your sign-in attempt expired or was ended. Sign in again from the start.');

/** Trade the challenge token and a code for a session. */
export async function completeLoginChallenge(
  deps: IdentityDeps,
  token: string,
  code: string,
  meta: SessionMeta & { requestId?: string } = {},
) {
  const now = new Date();
  const challenge = token
    ? await deps.db.loginChallenge.findUnique({ where: { tokenHash: hashToken(token) }, include: { user: true } })
    : null;
  if (!challenge || challenge.usedAt || challenge.expiresAt <= now || challenge.attempts >= CHALLENGE_MAX_ATTEMPTS) {
    await burnPasswordCheck(code); // similar timing whatever the reason
    throw challengeExpired();
  }
  const { user } = challenge;
  const how = user.mfaEnabledAt ? await verifySecondFactor(deps, user, code) : null;
  const auditActor = userActor(user.id, { requestId: meta.requestId, ip: meta.ip });
  if (!how) {
    const updated = await deps.db.loginChallenge.update({
      where: { id: challenge.id },
      data: { attempts: { increment: 1 } },
    });
    await writeAudit(deps.db, auditActor, {
      action: 'user.mfa_failed',
      result: 'FAILURE',
      targetType: 'user',
      targetId: user.id,
    });
    const left = CHALLENGE_MAX_ATTEMPTS - updated.attempts;
    if (left <= 0) throw challengeExpired();
    throw new BadRequestError(
      'WRONG_CODE',
      `That code is incorrect or expired. ${left} attempt${left === 1 ? '' : 's'} left.`,
      {
        fields: { code: `Incorrect or expired code. ${left} attempt${left === 1 ? '' : 's'} left.` },
        attemptsLeft: left,
      },
    );
  }
  const claimed = await deps.db.loginChallenge.updateMany({
    where: { id: challenge.id, usedAt: null },
    data: { usedAt: now },
  });
  if (claimed.count !== 1) throw challengeExpired();
  const { token: sessionToken, session } = await createSession(deps.db, user.id, meta);
  await writeAudit(deps.db, auditActor, {
    action: 'user.logged_in',
    targetType: 'session',
    targetId: session.id,
    metadata: { method: challenge.method, secondFactor: how },
  });
  let codesLeft: number | undefined;
  if (how === 'recovery') {
    codesLeft = await recoveryCodesLeft(deps.db, user.id);
    await notifySecurityEvent(deps, user, 'recovery_code_used', meta);
  }
  return {
    user,
    sessionToken,
    sessionId: session.id,
    usedRecoveryCode: how === 'recovery',
    recoveryCodesLeft: codesLeft,
  };
}
