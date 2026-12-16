export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  /** `false` when no provider is configured: callers must tell the user instead of pretending an email was sent. */
  readonly configured: boolean;
  send(message: EmailMessage): Promise<void>;
}

export class EmailNotConfiguredError extends Error {
  constructor() {
    super('Email delivery is not configured on this server');
    this.name = 'EmailNotConfiguredError';
  }
}

/** Sends through Resend's HTTP API (https://resend.com/docs/api-reference/emails/send-email). */
export class ResendMailer implements Mailer {
  readonly configured = true;
  constructor(
    private readonly apiKey: string,
    private readonly from: string,
    private readonly timeoutMs = 10_000,
  ) {}

  async send(m: EmailMessage): Promise<void> {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.apiKey}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: this.from, to: [m.to], subject: m.subject, text: m.text }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      // The response body may echo the address; keep only the status in the error.
      throw new Error(`email provider responded ${res.status}`);
    }
  }
}

/** Splits `Name <address>` (or a bare address) into its parts. */
export function parseSender(from: string): { name?: string; email: string } {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/.exec(from);
  if (m) return m[1] ? { name: m[1], email: m[2]! } : { email: m[2]! };
  return { email: from.trim() };
}

/**
 * Sends through Brevo's HTTP API (https://developers.brevo.com/reference/sendtransacemail). HTTPS works on hosts that
 * block outgoing SMTP (Render's free plan), and Brevo needs only a verified sender address, not a domain.
 */
export class BrevoMailer implements Mailer {
  readonly configured = true;
  private readonly sender: { name?: string; email: string };
  constructor(
    private readonly apiKey: string,
    from: string,
    private readonly timeoutMs = 10_000,
  ) {
    this.sender = parseSender(from);
  }

  async send(m: EmailMessage): Promise<void> {
    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': this.apiKey, 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ sender: this.sender, to: [{ email: m.to }], subject: m.subject, textContent: m.text }),
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok) {
      // The response body may echo the address; keep only the status in the error.
      throw new Error(`email provider responded ${res.status}`);
    }
  }
}

/** The configured provider (Brevo first, then Resend), or `undefined` when none is. */
export function providerMailer(env: {
  BREVO_API_KEY?: string | undefined;
  RESEND_API_KEY?: string | undefined;
  EMAIL_FROM: string;
}): Mailer | undefined {
  if (env.BREVO_API_KEY) return new BrevoMailer(env.BREVO_API_KEY, env.EMAIL_FROM);
  if (env.RESEND_API_KEY) return new ResendMailer(env.RESEND_API_KEY, env.EMAIL_FROM);
  return undefined;
}

/** Keeps messages in memory. Used by tests, and in development where emails are printed to the log instead. */
export class MemoryMailer implements Mailer {
  readonly configured = true;
  readonly sent: EmailMessage[] = [];
  constructor(private readonly onSend?: (m: EmailMessage) => void) {}
  send(m: EmailMessage): Promise<void> {
    this.sent.push(m);
    this.onSend?.(m);
    return Promise.resolve();
  }
  /** The first https/http link in the most recent email to `to` (tests use it to follow verification links). */
  lastLinkTo(to: string): string | undefined {
    const msg = [...this.sent].reverse().find((m) => m.to === to);
    return msg?.text.match(/https?:\/\/\S+/)?.[0];
  }
}

export class DisabledMailer implements Mailer {
  readonly configured = false;
  send(): Promise<void> {
    return Promise.reject(new EmailNotConfiguredError());
  }
}
