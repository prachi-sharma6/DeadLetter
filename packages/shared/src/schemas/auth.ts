import { z } from 'zod';
import { PASSWORD_RULES } from '../domain/password';

export { PASSWORD_RULES, passwordChecklist } from '../domain/password';

/** Trimmed and lower-cased so uniqueness is case-insensitive. */
export const emailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254, 'Email is too long')
  .pipe(z.email('Enter a valid email address'));

const COMMON_PASSWORDS = new Set([
  'password1234',
  'password12345',
  'passwordpassword',
  'qwertyuiopas',
  '123456789012',
  '1234567890123',
  'iloveyou1234',
  'administrator',
  'letmein12345',
  'welcome12345',
  'changeme1234',
  'deadletter123',
  // The usual ways people satisfy composition rules ("Password@123"), compared lower-cased.
  'password@123',
  'password@1234',
  'password123!',
  'password1234!',
  'p@ssw0rd1234',
  'p@ssword1234',
  'welcome@1234',
  'welcome@12345',
  'qwerty@12345',
  'qwerty@123456',
  'admin@123456',
  'changeme@123',
  'letmein@1234',
  'iloveyou@123',
  'deadletter@123',
  'deadletter@1234',
]);

/**
 * At least 12 characters with an uppercase letter, a lowercase letter, a number and a symbol; not one of the most
 * common choices and not a run of the same few characters. The service also rejects passwords that contain the
 * user's email or name and, in production, passwords known from data breaches.
 */
export const passwordSchema = z
  .string()
  .max(128, 'Use at most 128 characters')
  .superRefine((p, ctx) => {
    const missing = PASSWORD_RULES.filter((r) => !r.test(p));
    if (missing.length) {
      ctx.addIssue({
        code: 'custom',
        message:
          missing.length === 1
            ? `Add ${missing[0]!.label.toLowerCase()}`
            : 'Use at least 12 characters with an uppercase letter, a lowercase letter, a number and a symbol',
      });
      return;
    }
    if (new Set(p).size <= 4) ctx.addIssue({ code: 'custom', message: 'Use more than 4 different characters' });
    else if (COMMON_PASSWORDS.has(p.toLowerCase()))
      ctx.addIssue({ code: 'custom', message: 'This password is too common' });
  });

const passwordsMatch =
  <K extends string>(key: K) =>
  (v: Record<K | 'confirmPassword', string>, ctx: z.RefinementCtx) => {
    if (v[key] !== v.confirmPassword) {
      ctx.addIssue({ code: 'custom', path: ['confirmPassword'], message: 'Passwords do not match' });
    }
  };
const confirmPassword = z.string().max(128);

export const nameSchema = z.string().trim().min(1, 'Name is required').max(80, 'Name is too long');

export const signupSchema = z
  .object({ name: nameSchema, email: emailSchema, password: passwordSchema, confirmPassword })
  .superRefine(passwordsMatch('password'));
export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required').max(128),
});
export const tokenSchema = z.object({ token: z.string().min(20).max(200) });
export const forgotPasswordSchema = z.object({ email: emailSchema });
export const resetPasswordSchema = z
  .object({ token: z.string().min(20).max(200), password: passwordSchema, confirmPassword })
  .superRefine(passwordsMatch('password'));
export const changePasswordSchema = z
  .object({
    /** Empty only for accounts without a password yet (created with Google); the service checks which. */
    currentPassword: z.string().max(128).default(''),
    newPassword: passwordSchema,
    confirmPassword,
  })
  .superRefine(passwordsMatch('newPassword'));
export const updateProfileSchema = z.object({ name: nameSchema });
/** `code` is the two-step sign-in code (or a recovery code), required when two-step sign-in is on. */
export const deleteAccountSchema = z.object({
  password: z.string().min(1).max(128),
  code: z.string().max(40).optional(),
});

/** A 6-digit authenticator code, or a recovery code like `a1b2c-d3e4f` (case and dashes ignored). */
export const mfaCodeSchema = z
  .string()
  .trim()
  .min(6, 'Enter the 6-digit code')
  .max(40)
  .transform((c) => c.replace(/[\s-]/g, '').toLowerCase());
export const mfaLoginSchema = z.object({ code: mfaCodeSchema });
export const mfaSetupSchema = z.object({ password: z.string().max(128).default('') });
export const mfaEnableSchema = z.object({
  code: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'Enter the 6-digit code from the app'),
});
export const mfaConfirmSchema = z.object({ password: z.string().max(128).default(''), code: mfaCodeSchema });

export type SignupInput = z.infer<typeof signupSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
