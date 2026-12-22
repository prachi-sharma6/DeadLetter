import {
  changePassword,
  completeLoginChallenge,
  deleteAccount,
  disableMfa,
  enableMfa,
  recoveryCodesLeft,
  regenerateRecoveryCodes,
  startMfaSetup,
  exportAccount,
  finishGoogleSignIn,
  GoogleSignInError,
  safeNextPath,
  signInWithGoogle,
  startGoogleSignIn,
  type GoogleClient,
  type GoogleFlowState,
  listActiveSessions,
  listMyOrgs,
  login,
  publicUser,
  requestPasswordReset,
  resendVerification,
  resetPassword,
  revokeOtherSessions,
  revokeSession,
  signup,
  updateProfile,
  verifyEmail,
  NotFoundError,
  writeAudit,
} from '@deadletter/core';
import {
  changePasswordSchema,
  deleteAccountSchema,
  forgotPasswordSchema,
  loginSchema,
  mfaConfirmSchema,
  mfaEnableSchema,
  mfaLoginSchema,
  mfaSetupSchema,
  resetPasswordSchema,
  signupSchema,
  tokenSchema,
  updateProfileSchema,
} from '@deadletter/shared';
import { requestMeta, requireAuth } from '../http/context';
import { RULES } from '../http/rate-limit';
import { ok, parse, route } from '../http/registry';
import type { ApiConfig } from '../config';
import {
  clearGoogleFlowCookie,
  clearMfaChallengeCookie,
  clearSessionCookie,
  readGoogleFlowCookie,
  readMfaChallengeCookie,
  setGoogleFlowCookie,
  setMfaChallengeCookie,
  setSessionCookie,
} from '../http/session-cookie';

const googleClient = (config: ApiConfig): GoogleClient | null =>
  config.GOOGLE_CLIENT_ID && config.GOOGLE_CLIENT_SECRET
    ? {
        clientId: config.GOOGLE_CLIENT_ID,
        clientSecret: config.GOOGLE_CLIENT_SECRET,
        redirectUri: `${config.APP_ORIGIN}/api/auth/google/callback`,
      }
    : null;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
/** Back to the sign-in page with a reason it can explain (and the page the user wanted, if any). */
const failUrl = (reason: string, next = '/') =>
  `/login?google=${encodeURIComponent(reason)}${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}`;

/** Email from the body (lower-cased) for per-account rate limits; null when absent so only the IP limit applies. */
const bodyEmail = (body: unknown) => {
  const e = (body as { email?: unknown } | undefined)?.email;
  return typeof e === 'string' && e.length <= 254 ? e.trim().toLowerCase() : null;
};

export const authRoutes = [
  route({
    method: 'post',
    path: '/auth/signup',
    scope: 'public',
    summary: 'Create an account (and its own organization) and sign in',
    limits: [(req) => [RULES.signupIp, req.ip ?? '']],
    handler: async (req, res, deps) => {
      const input = parse(signupSchema, req.body);
      const r = await signup(deps.identity, input, requestMeta(req));
      setSessionCookie(res, deps.config, r.sessionToken);
      return ok(
        res,
        {
          user: publicUser(r.user),
          verificationEmailSent: r.emailSent,
          emailConfigured: deps.identity.mailer.configured,
        },
        201,
      );
    },
  }),
  route({
    method: 'post',
    path: '/auth/login',
    scope: 'public',
    summary: 'Sign in with email and password',
    limits: [
      (req) => [RULES.loginIp, req.ip ?? ''],
      (req) => (bodyEmail(req.body) ? [RULES.loginEmail, bodyEmail(req.body)!] : null),
    ],
    handler: async (req, res, deps) => {
      const input = parse(loginSchema, req.body);
      const r = await login(deps.identity, input, requestMeta(req));
      if (r.mfaRequired) {
        setMfaChallengeCookie(res, deps.config, r.challengeToken);
        return { mfaRequired: true };
      }
      setSessionCookie(res, deps.config, r.sessionToken);
      return { mfaRequired: false, user: publicUser(r.user) };
    },
  }),
  route({
    method: 'post',
    path: '/auth/login/mfa',
    scope: 'public',
    summary: 'Second step of signing in: the authenticator code (or a recovery code)',
    limits: [(req) => [RULES.mfaIp, req.ip ?? '']],
    handler: async (req, res, deps) => {
      const { code } = parse(mfaLoginSchema, req.body);
      const r = await completeLoginChallenge(
        deps.identity,
        readMfaChallengeCookie(req, deps.config),
        code,
        requestMeta(req),
      ).catch((err: unknown) => {
        // A finished challenge (expired, used up) can never succeed: drop its cookie. Wrong codes keep it.
        if ((err as { code?: string }).code === 'UNAUTHENTICATED') clearMfaChallengeCookie(res, deps.config);
        throw err;
      });
      clearMfaChallengeCookie(res, deps.config);
      setSessionCookie(res, deps.config, r.sessionToken);
      return {
        user: publicUser(r.user),
        usedRecoveryCode: r.usedRecoveryCode,
        recoveryCodesLeft: r.recoveryCodesLeft,
      };
    },
  }),
  route({
    method: 'get',
    path: '/auth/google/start',
    scope: 'public',
    summary: 'Start "Sign in with Google" (redirects to Google)',
    limits: [(req) => [RULES.googleIp, req.ip ?? '']],
    handler: (req, res, deps) => {
      const client = googleClient(deps.config);
      if (!client) return res.redirect(302, failUrl('unavailable'));
      const { url, flow } = startGoogleSignIn(client, req.query.next);
      setGoogleFlowCookie(res, deps.config, flow);
      return res.redirect(302, url);
    },
  }),
  route({
    method: 'get',
    path: '/auth/google/callback',
    scope: 'public',
    summary: 'Google sends the browser back here; signs in and redirects into the app',
    limits: [(req) => [RULES.googleIp, req.ip ?? '']],
    handler: async (req, res, deps) => {
      const client = googleClient(deps.config);
      const saved = readGoogleFlowCookie(req, deps.config);
      clearGoogleFlowCookie(res, deps.config);
      const next = safeNextPath(saved?.next);
      if (!client) return res.redirect(302, failUrl('unavailable'));
      if (!saved) return res.redirect(302, failUrl('state_mismatch'));
      const flow: GoogleFlowState = {
        state: str(saved.state),
        nonce: str(saved.nonce),
        verifier: str(saved.verifier),
        next,
      };
      try {
        const profile = await finishGoogleSignIn(client, flow, req.query);
        const r = await signInWithGoogle(deps.identity, profile, requestMeta(req));
        if (r.mfaRequired) {
          setMfaChallengeCookie(res, deps.config, r.challengeToken);
          return res.redirect(302, `/login?mfa=1${next !== '/' ? `&next=${encodeURIComponent(next)}` : ''}`);
        }
        setSessionCookie(res, deps.config, r.sessionToken);
        return res.redirect(302, next);
      } catch (err) {
        if (!(err instanceof GoogleSignInError)) throw err;
        req.log.warn({ reason: err.reason }, 'google sign-in failed');
        return res.redirect(302, failUrl(err.reason, next));
      }
    },
  }),
  route({
    method: 'post',
    path: '/auth/logout',
    scope: 'public',
    summary: 'Sign out of this session',
    handler: async (req, res, deps) => {
      if (req.auth) await revokeSession(deps.db, req.auth.user.id, req.auth.session.id);
      clearSessionCookie(res, deps.config);
      return { loggedOut: true };
    },
  }),
  route({
    method: 'get',
    path: '/auth/me',
    scope: 'user',
    summary: 'The signed-in user and their organizations',
    handler: async (req, _res, deps) => {
      const { user } = requireAuth(req);
      return {
        user: publicUser(user),
        orgs: await listMyOrgs(deps.db, user.id),
        emailConfigured: deps.identity.mailer.configured,
      };
    },
  }),
  route({
    method: 'patch',
    path: '/auth/me',
    scope: 'user',
    summary: 'Update profile',
    handler: async (req, _res, deps) => {
      const { actor } = requireAuth(req);
      return { user: publicUser(await updateProfile(deps.identity, actor, parse(updateProfileSchema, req.body))) };
    },
  }),
  route({
    method: 'post',
    path: '/auth/verify-email',
    scope: 'public',
    summary: 'Confirm an email address with the emailed token',
    limits: [(req) => [RULES.tokenIp, req.ip ?? '']],
    handler: async (req, _res, deps) => {
      const { token } = parse(tokenSchema, req.body);
      return { user: publicUser(await verifyEmail(deps.identity, token, requestMeta(req))) };
    },
  }),
  route({
    method: 'post',
    path: '/auth/resend-verification',
    scope: 'user',
    summary: 'Send a new verification email',
    limits: [(req) => (req.auth ? [RULES.resendUser, req.auth.user.id] : null)],
    handler: async (req, _res, deps) => resendVerification(deps.identity, requireAuth(req).user),
  }),
  route({
    method: 'post',
    path: '/auth/forgot-password',
    scope: 'public',
    summary: 'Email a password-reset link (same answer whether or not the account exists)',
    limits: [
      (req) => [RULES.forgotIp, req.ip ?? ''],
      (req) => (bodyEmail(req.body) ? [RULES.forgotEmail, bodyEmail(req.body)!] : null),
    ],
    handler: async (req, _res, deps) =>
      requestPasswordReset(deps.identity, parse(forgotPasswordSchema, req.body).email),
  }),
  route({
    method: 'post',
    path: '/auth/reset-password',
    scope: 'public',
    summary: 'Set a new password with the emailed token; signs out every session',
    limits: [(req) => [RULES.tokenIp, req.ip ?? '']],
    handler: async (req, res, deps) => {
      await resetPassword(deps.identity, parse(resetPasswordSchema, req.body), requestMeta(req));
      clearSessionCookie(res, deps.config);
      return { reset: true };
    },
  }),
  route({
    method: 'post',
    path: '/auth/change-password',
    scope: 'user',
    summary: 'Change password; signs out every other session',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, _res, deps) => {
      const { actor, session } = requireAuth(req);
      const input = parse(changePasswordSchema, req.body);
      await changePassword(deps.identity, actor, { ...input, currentSessionId: session.id }, requestMeta(req));
      return { changed: true };
    },
  }),
  route({
    method: 'get',
    path: '/auth/mfa',
    scope: 'user',
    summary: 'Two-step sign-in status',
    handler: async (req, _res, deps) => {
      const { user } = requireAuth(req);
      return {
        enabled: user.mfaEnabledAt !== null,
        enabledAt: user.mfaEnabledAt,
        recoveryCodesLeft: user.mfaEnabledAt ? await recoveryCodesLeft(deps.db, user.id) : 0,
        available: Boolean(deps.identity.encryptionKey),
      };
    },
  }),
  route({
    method: 'post',
    path: '/auth/mfa/setup',
    scope: 'user',
    summary: 'Start turning on two-step sign-in: returns the secret for the authenticator app',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, res, deps) => {
      const { password } = parse(mfaSetupSchema, req.body);
      res.setHeader('cache-control', 'no-store');
      return ok(res, await startMfaSetup(deps.identity, requireAuth(req).actor, password));
    },
  }),
  route({
    method: 'post',
    path: '/auth/mfa/enable',
    scope: 'user',
    summary: 'Finish turning on two-step sign-in with a first code; returns recovery codes once',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, res, deps) => {
      const { code } = parse(mfaEnableSchema, req.body);
      res.setHeader('cache-control', 'no-store');
      return ok(res, await enableMfa(deps.identity, requireAuth(req).actor, code, requestMeta(req)));
    },
  }),
  route({
    method: 'post',
    path: '/auth/mfa/disable',
    scope: 'user',
    summary: 'Turn off two-step sign-in (password and a current code required)',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, _res, deps) => {
      await disableMfa(deps.identity, requireAuth(req).actor, parse(mfaConfirmSchema, req.body), requestMeta(req));
      return { disabled: true };
    },
  }),
  route({
    method: 'post',
    path: '/auth/mfa/recovery-codes',
    scope: 'user',
    summary: 'Replace the recovery codes (password and a current code required); returns them once',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, res, deps) => {
      const input = parse(mfaConfirmSchema, req.body);
      res.setHeader('cache-control', 'no-store');
      return ok(res, await regenerateRecoveryCodes(deps.identity, requireAuth(req).actor, input, requestMeta(req)));
    },
  }),
  route({
    method: 'get',
    path: '/auth/sessions',
    scope: 'user',
    summary: 'Active sessions of the signed-in user',
    handler: async (req, _res, deps) => {
      const { user, session } = requireAuth(req);
      const rows = await listActiveSessions(deps.db, user.id);
      return rows.map((s) => ({ ...s, current: s.id === session.id }));
    },
  }),
  route({
    method: 'delete',
    path: '/auth/sessions/:sessionId',
    scope: 'user',
    summary: 'Sign out one session',
    handler: async (req, res, deps) => {
      const { user, session, actor } = requireAuth(req);
      const id = String(req.params.sessionId);
      if (!(await revokeSession(deps.db, user.id, id))) throw new NotFoundError('Session');
      await writeAudit(deps.db, actor, { action: 'session.revoked', targetType: 'session', targetId: id });
      if (id === session.id) clearSessionCookie(res, deps.config);
      return { revoked: true };
    },
  }),
  route({
    method: 'post',
    path: '/auth/sessions/revoke-others',
    scope: 'user',
    summary: 'Sign out every other session',
    handler: async (req, _res, deps) => {
      const { user, session, actor } = requireAuth(req);
      const revoked = await revokeOtherSessions(deps.db, user.id, session.id);
      await writeAudit(deps.db, actor, { action: 'session.revoked_others', metadata: { revoked } });
      return { revoked };
    },
  }),
  route({
    method: 'get',
    path: '/auth/me/export',
    scope: 'user',
    summary: 'Download everything stored about the signed-in user',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, res, deps) => {
      const data = await exportAccount(deps.identity, requireAuth(req).user.id);
      res.setHeader('content-disposition', 'attachment; filename="deadletter-account-export.json"');
      return data;
    },
  }),
  route({
    method: 'delete',
    path: '/auth/me',
    scope: 'user',
    summary: 'Delete the account (password required; accounts without one type their email)',
    limits: [(req) => (req.auth ? [RULES.sensitiveUser, req.auth.user.id] : null)],
    handler: async (req, res, deps) => {
      const { actor } = requireAuth(req);
      const input = parse(deleteAccountSchema, req.body);
      await deleteAccount(deps.identity, actor, input.password, input.code);
      clearSessionCookie(res, deps.config);
      return { deleted: true };
    },
  }),
];
