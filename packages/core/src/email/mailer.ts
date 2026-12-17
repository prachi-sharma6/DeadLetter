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

/**
 * The error for a refused send. For 401/403 (a problem with our own account: key, allowed IPs, activation) the
 * provider's reason is kept, with any email address masked; other statuses keep only the code, because their body
 * may echo the recipient.
 */
async function providerError(res: Response): Promise<Error> {
  let reason = '';
  if (res.status === 401 || res.status === 403) {
    const body = (await res.text().catch(() => '')).slice(0, 500);
    try {
      const j = JSON.parse(body) as { code?: unknown; message?: unknown };
      reason = [j.code, j.message].filter((x) => typeof x === 'string').join(': ');
    } catch {
      reason = body;
    }
    reason = reason
      .replace(/[^\s@<>"'(),;]+@[^\s@<>"'(),;]+/g, '[email]')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 300);
  }
  return new Error(`email provider responded ${res.status}${reason ? ` (${reason})` : ''}`);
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
    if (!res.ok) throw await providerError(res);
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
    if (!res.ok) throw await providerError(res);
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
