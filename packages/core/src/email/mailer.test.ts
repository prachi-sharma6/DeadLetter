import { afterEach, describe, expect, it, vi } from 'vitest';
import { BrevoMailer, ResendMailer, parseSender, providerMailer } from './mailer';

afterEach(() => vi.unstubAllGlobals());

describe('parseSender', () => {
  it('splits a display name from the address', () => {
    expect(parseSender('DeadLetter <me@example.com>')).toEqual({ name: 'DeadLetter', email: 'me@example.com' });
    expect(parseSender('"Dead Letter" <me@example.com>')).toEqual({ name: 'Dead Letter', email: 'me@example.com' });
  });
  it('accepts a bare address', () => {
    expect(parseSender('<me@example.com>')).toEqual({ email: 'me@example.com' });
    expect(parseSender(' me@example.com ')).toEqual({ email: 'me@example.com' });
  });
});

describe('BrevoMailer', () => {
  it('posts the message to the Brevo API', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response('{"messageId":"x"}', { status: 201 }));
    vi.stubGlobal('fetch', fetchMock);
    await new BrevoMailer('xkeysib-test', 'DeadLetter <me@example.com>').send({
      to: 'you@example.org',
      subject: 'Hi',
      text: 'Body',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.brevo.com/v3/smtp/email');
    expect((init.headers as Record<string, string>)['api-key']).toBe('xkeysib-test');
    expect(JSON.parse(init.body as string)).toEqual({
      sender: { name: 'DeadLetter', email: 'me@example.com' },
      to: [{ email: 'you@example.org' }],
      subject: 'Hi',
      textContent: 'Body',
    });
  });

  it('reports only the status on failure, never the response body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response('{"message":"you@example.org bad"}', { status: 400 })),
    );
    const err = await new BrevoMailer('xkeysib-test', 'me@example.com')
      .send({ to: 'you@example.org', subject: 's', text: 't' })
      .catch((e: Error) => e);
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('email provider responded 400');
  });
});

describe('providerMailer', () => {
  it('prefers Brevo, then Resend, else none', () => {
    const from = 'me@example.com';
    expect(providerMailer({ BREVO_API_KEY: 'xkeysib-a', RESEND_API_KEY: 're_b', EMAIL_FROM: from })).toBeInstanceOf(
      BrevoMailer,
    );
    expect(providerMailer({ RESEND_API_KEY: 're_b', EMAIL_FROM: from })).toBeInstanceOf(ResendMailer);
    expect(providerMailer({ EMAIL_FROM: from })).toBeUndefined();
  });
});
