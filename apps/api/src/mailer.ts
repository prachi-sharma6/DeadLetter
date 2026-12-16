import { DisabledMailer, MemoryMailer, providerMailer, type Mailer } from '@deadletter/core';
import type { Logger } from '@deadletter/runtime';
import type { ApiConfig } from './config';

/**
 * Brevo or Resend when configured. In development without a key, emails are logged (with their links) instead of
 * sent. In production without a key, email is reported as not configured: features that depend on it say so honestly.
 */
export function createMailer(config: ApiConfig, logger: Logger): Mailer {
  const provider = providerMailer(config);
  if (provider) return provider;
  if (config.NODE_ENV !== 'production') {
    return new MemoryMailer((m) =>
      logger.info({ to: m.to, subject: m.subject, body: m.text }, 'email (development: logged, not sent)'),
    );
  }
  logger.warn(
    'No email provider (BREVO_API_KEY or RESEND_API_KEY): email verification, password reset and invitation emails are disabled',
  );
  return new DisabledMailer();
}
