import { z } from 'zod';

/** Email provider settings, shared by the API and the worker. Spread into each app's env schema. */
export const emailEnvShape = {
  /**
   * Brevo API key (free plan: 300 emails/day, no domain needed, only a verified sender address). Sent over HTTPS, so it
   * works where outgoing SMTP is blocked (Render's free plan). Takes precedence over Resend.
   */
  BREVO_API_KEY: z.string().startsWith('xkeysib-', 'must be a Brevo API key (xkeysib-…)').optional(),
  /** Resend API key. Without a verified domain, Resend delivers only to the account owner's own address. */
  RESEND_API_KEY: z.string().startsWith('re_', 'must be a Resend API key (re_…)').optional(),
  /** Sender, e.g. `DeadLetter <you@gmail.com>`. With Brevo, the address must be a verified sender there. */
  EMAIL_FROM: z.string().min(3).default('DeadLetter <onboarding@resend.dev>'),
};

/** Error tracking (Sentry, free Developer plan). Without a DSN nothing is sent. */
export const errorTrackingEnvShape = {
  /** Sentry DSN for server errors (API and worker), e.g. `https://<key>@o1.ingest.sentry.io/42`. */
  SENTRY_DSN: z.url().optional(),
};

/** Brevo rejects senders it has not verified; the Resend test address is never one of them. */
export function checkEmailEnv(env: { BREVO_API_KEY?: string | undefined; EMAIL_FROM: string }) {
  if (env.BREVO_API_KEY && /onboarding@resend\.dev/.test(env.EMAIL_FROM)) {
    throw new Error('EMAIL_FROM must be your Brevo-verified sender address when BREVO_API_KEY is set');
  }
}
