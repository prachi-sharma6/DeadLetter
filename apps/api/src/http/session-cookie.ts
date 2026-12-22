import type { Request, Response } from 'express';
import { parseCookie } from 'cookie';
import { SESSION_IDLE_TTL_MS } from '@deadletter/core';
import type { ApiConfig } from '../config';

/**
 * Over HTTPS the cookie uses the `__Host-` prefix: browsers only accept it when it is Secure, has Path=/ and no Domain,
 * so it can never be set or shadowed by a sibling subdomain. Plain-http development uses an unprefixed name.
 */
export const sessionCookieName = (config: ApiConfig) =>
  config.APP_ORIGIN.startsWith('https://') ? '__Host-dl_session' : 'dl_session';

const cookieOptions = (config: ApiConfig) => ({
  httpOnly: true,
  secure: config.APP_ORIGIN.startsWith('https://'),
  sameSite: 'lax' as const,
  path: '/',
});

export function readSessionToken(req: Request, config: ApiConfig): string | undefined {
  const header = req.headers.cookie;
  return header ? parseCookie(header)[sessionCookieName(config)] : undefined;
}

export function setSessionCookie(res: Response, config: ApiConfig, token: string) {
  res.cookie(sessionCookieName(config), token, { ...cookieOptions(config), maxAge: SESSION_IDLE_TTL_MS });
}

export function clearSessionCookie(res: Response, config: ApiConfig) {
  res.clearCookie(sessionCookieName(config), cookieOptions(config));
}

/**
 * Short-lived cookie that carries the Google sign-in state (state, nonce, PKCE verifier, where to land) from the
 * redirect to Google until Google sends the browser back. HttpOnly, and SameSite=Lax so it comes back on that
 * top-level redirect. It holds nothing secret beyond this one attempt and is deleted at the callback.
 */
const googleFlowCookieName = (config: ApiConfig) =>
  config.APP_ORIGIN.startsWith('https://') ? '__Host-dl_google' : 'dl_google';
const GOOGLE_FLOW_TTL_MS = 10 * 60_000;

export function setGoogleFlowCookie(res: Response, config: ApiConfig, flow: object) {
  res.cookie(googleFlowCookieName(config), Buffer.from(JSON.stringify(flow)).toString('base64url'), {
    ...cookieOptions(config),
    maxAge: GOOGLE_FLOW_TTL_MS,
  });
}

export function readGoogleFlowCookie(req: Request, config: ApiConfig): Record<string, unknown> | null {
  const header = req.headers.cookie;
  const raw = header ? parseCookie(header)[googleFlowCookieName(config)] : undefined;
  if (!raw || raw.length > 2000) return null;
  try {
    const v: unknown = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * Short-lived cookie for two-step sign-in: after a correct password (or Google), it holds the sign-in challenge token
 * until the user enters the authenticator code. HttpOnly, so page scripts never see it; ends with the challenge.
 */
const mfaCookieName = (config: ApiConfig) => (config.APP_ORIGIN.startsWith('https://') ? '__Host-dl_mfa' : 'dl_mfa');

export function setMfaChallengeCookie(res: Response, config: ApiConfig, token: string) {
  res.cookie(mfaCookieName(config), token, { ...cookieOptions(config), maxAge: 10 * 60_000 });
}

export function readMfaChallengeCookie(req: Request, config: ApiConfig): string {
  const header = req.headers.cookie;
  const v = header ? parseCookie(header)[mfaCookieName(config)] : undefined;
  return v && v.length <= 200 ? v : '';
}

export function clearMfaChallengeCookie(res: Response, config: ApiConfig) {
  res.clearCookie(mfaCookieName(config), cookieOptions(config));
}

export function clearGoogleFlowCookie(res: Response, config: ApiConfig) {
  res.clearCookie(googleFlowCookieName(config), cookieOptions(config));
}
