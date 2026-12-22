import type { EmailMessage } from './mailer';

// Plain-text emails: they render everywhere, are hard to get wrong, and contain nothing but the link.

export const verifyEmailMessage = (to: string, name: string, link: string): EmailMessage => ({
  to,
  subject: 'Verify your DeadLetter email',
  text: `Hi ${name},\n\nConfirm your email address to finish setting up DeadLetter:\n\n${link}\n\nThis link expires in 24 hours. If you did not sign up, ignore this email.\n`,
});

export const resetPasswordMessage = (to: string, link: string): EmailMessage => ({
  to,
  subject: 'Reset your DeadLetter password',
  text: `Someone asked to reset the password for this DeadLetter account.\n\nChoose a new password here:\n\n${link}\n\nThis link expires in 1 hour and works once. If it was not you, ignore this email; your password is unchanged.\n`,
});

export const inviteMessage = (to: string, orgName: string, inviterName: string, link: string): EmailMessage => ({
  to,
  subject: `${inviterName} invited you to ${orgName} on DeadLetter`,
  text: `${inviterName} invited you to join "${orgName}" on DeadLetter.\n\nAccept the invitation:\n\n${link}\n\nThis invitation expires in 7 days.\n`,
});

/** What changed, in words the email can use: "Your password was changed." */
export type SecurityEvent = 'password_changed' | 'password_reset' | 'password_set' | 'google_linked';

const SECURITY_TEXT: Record<SecurityEvent, { subject: string; body: string }> = {
  password_changed: { subject: 'Your DeadLetter password was changed', body: 'Your password was changed.' },
  password_reset: {
    subject: 'Your DeadLetter password was reset',
    body: 'Your password was reset with an emailed link, and every device was signed out.',
  },
  password_set: {
    subject: 'A password was added to your DeadLetter account',
    body: 'A password was added to your account, so you can now also sign in with your email and password.',
  },
  google_linked: {
    subject: 'Google sign-in was added to your DeadLetter account',
    body: 'Your account can now be signed in to with "Continue with Google".',
  },
};

/** "Something changed on your account" notice, so the owner hears about it even if it was not them. */
export const securityNoticeMessage = (
  to: string,
  name: string,
  event: SecurityEvent,
  details: { when: Date; ip?: string; appOrigin: string },
): EmailMessage => {
  const t = SECURITY_TEXT[event];
  const where = details.ip ? ` from IP address ${details.ip}` : '';
  return {
    to,
    subject: t.subject,
    text: `Hi ${name},\n\n${t.body}\n\nWhen: ${details.when.toUTCString()}${where}\n\nIf this was you, there is nothing to do.\n\nIf it was not you, reset your password now and then review your account's signed-in devices:\n\n${details.appOrigin}/forgot-password\n\n${details.appOrigin}/account\n`,
  };
};
