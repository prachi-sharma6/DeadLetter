import { describe, expect, it } from 'vitest';
import {
  createApiKeySchema,
  emailSchema,
  hasRole,
  inviteSchema,
  passwordChecklist,
  passwordSchema,
  signupSchema,
} from '../index';

describe('auth schemas', () => {
  it('normalizes email to trimmed lower case and rejects invalid ones', () => {
    expect(emailSchema.parse('  Bob@Example.COM ')).toBe('bob@example.com');
    expect(emailSchema.safeParse('not-an-email').success).toBe(false);
    expect(emailSchema.safeParse(`${'a'.repeat(250)}@x.io`).success).toBe(false);
  });

  it('needs 12+ characters with upper and lower case, a number and a symbol', () => {
    expect(passwordSchema.safeParse('Short1!').success).toBe(false);
    expect(passwordSchema.safeParse('correct horse battery staple').success).toBe(false); // no upper, number, symbol
    expect(passwordSchema.safeParse('Correct horse battery staple').success).toBe(false); // no number, symbol
    expect(passwordSchema.safeParse('Correct horse battery 9').success).toBe(false); // no symbol
    expect(passwordSchema.safeParse('Aa1!Aa1!Aa1!Aa1!').success).toBe(false); // too few different characters
    expect(passwordSchema.safeParse('Password@1234').success).toBe(false); // common
    expect(passwordSchema.safeParse(`Aa1!${'x'.repeat(126)}`).success).toBe(false); // too long
    expect(passwordSchema.safeParse('Correct horse battery 9!').success).toBe(true);
    expect(passwordSchema.safeParse('Ünïcödé-Pässwörd-7').success).toBe(true); // letters beyond A-Z count
  });

  it('lists the rules for the live checklist', () => {
    expect(passwordChecklist('abc').map((r) => [r.id, r.met])).toEqual([
      ['length', false],
      ['upper', false],
      ['lower', true],
      ['number', false],
      ['symbol', false],
    ]);
  });

  it('checks that the retyped password matches', () => {
    const base = { name: 'A', email: 'a@b.test', password: 'Correct horse battery 9!' };
    expect(signupSchema.safeParse({ ...base, confirmPassword: base.password }).success).toBe(true);
    const r = signupSchema.safeParse({ ...base, confirmPassword: 'other' });
    expect(r.success ? [] : r.error.issues.map((i) => i.path[0])).toEqual(['confirmPassword']);
  });

  it('validates sign-up and reports the failing field', () => {
    const r = signupSchema.safeParse({ name: '', email: 'x', password: 'short' });
    expect(r.success).toBe(false);
    const fields = r.success ? [] : r.error.issues.map((i) => i.path[0]);
    expect(fields).toEqual(expect.arrayContaining(['name', 'email', 'password']));
  });
});

describe('roles and invites', () => {
  it('ranks roles', () => {
    expect(hasRole('OWNER', 'ADMIN')).toBe(true);
    expect(hasRole('MEMBER', 'ADMIN')).toBe(false);
    expect(hasRole('VIEWER', 'VIEWER')).toBe(true);
  });

  it('never lets an invite grant ownership', () => {
    expect(inviteSchema.safeParse({ email: 'a@b.co', role: 'OWNER' }).success).toBe(false);
    expect(inviteSchema.parse({ email: 'a@b.co' }).role).toBe('MEMBER');
  });

  it('defaults API keys to all scopes and rejects unknown ones', () => {
    expect(createApiKeySchema.parse({ name: 'ci' }).scopes).toHaveLength(4);
    expect(createApiKeySchema.safeParse({ name: 'ci', scopes: ['admin'] }).success).toBe(false);
    expect(createApiKeySchema.safeParse({ name: 'ci', scopes: [] }).success).toBe(false);
  });
});
