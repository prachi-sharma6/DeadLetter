import { useState, type InputHTMLAttributes } from 'react';
import { Check, Circle, Eye, EyeOff } from 'lucide-react';
import { passwordChecklist } from '@deadletter/shared/password';
import { Field } from './ui';

/** Password input with a show/hide button. */
export function PasswordInput(props: InputHTMLAttributes<HTMLInputElement>) {
  const [shown, setShown] = useState(false);
  return (
    <div className="relative">
      <input {...props} className="input pr-10" type={shown ? 'text' : 'password'} />
      <button
        type="button"
        onClick={() => setShown((s) => !s)}
        className="absolute inset-y-0 right-0 flex w-10 items-center justify-center rounded-r-md text-muted hover:text-fg"
        aria-label={shown ? 'Hide password' : 'Show password'}
        aria-pressed={shown}
      >
        {shown ? <EyeOff className="size-4" aria-hidden /> : <Eye className="size-4" aria-hidden />}
      </button>
    </div>
  );
}

/** True when the password meets every rule and the retyped copy matches. */
export const passwordReady = (password: string, confirm: string) =>
  passwordChecklist(password).every((r) => r.met) && password === confirm;

/** Errors to show before sending anything, so the server only sees passwords that can pass. */
export function localPasswordErrors(password: string, confirm: string): { password?: string; confirm?: string } {
  const missing = passwordChecklist(password).filter((r) => !r.met);
  return {
    password: missing.length ? `Still needed: ${missing.map((r) => r.label.toLowerCase()).join(', ')}` : undefined,
    confirm: confirm !== password ? 'Passwords do not match' : undefined,
  };
}

/**
 * "New password" + "Retype password", with a live checklist of the rules and a match indicator. Used on sign-up,
 * password reset and the account page.
 */
export function NewPasswordFields({
  password,
  confirm,
  onPassword,
  onConfirm,
  errors,
  label = 'Password',
}: {
  password: string;
  confirm: string;
  onPassword: (v: string) => void;
  onConfirm: (v: string) => void;
  errors: { password?: string; confirm?: string };
  label?: string;
}) {
  const checks = passwordChecklist(password);
  const matches = confirm.length > 0 && confirm === password;
  return (
    <>
      <Field
        label={label}
        error={errors.password}
        hint={
          <ul className="mt-1 grid gap-x-4 gap-y-0.5 sm:grid-cols-2" aria-label="Password rules">
            {checks.map((c) => (
              <li key={c.id} className={`flex items-center gap-1.5 ${c.met ? 'text-ok' : ''}`}>
                {c.met ? <Check className="size-3.5" aria-hidden /> : <Circle className="size-3" aria-hidden />}
                <span>
                  {c.label}
                  <span className="sr-only">{c.met ? ' (done)' : ' (still needed)'}</span>
                </span>
              </li>
            ))}
          </ul>
        }
      >
        {(a) => (
          <PasswordInput
            {...a}
            autoComplete="new-password"
            required
            maxLength={128}
            value={password}
            onChange={(e) => onPassword(e.target.value)}
          />
        )}
      </Field>
      <Field
        label="Retype password"
        error={errors.confirm}
        hint={
          matches ? (
            <span className="flex items-center gap-1.5 text-ok">
              <Check className="size-3.5" aria-hidden /> Passwords match
            </span>
          ) : undefined
        }
      >
        {(a) => (
          <PasswordInput
            {...a}
            autoComplete="new-password"
            required
            maxLength={128}
            value={confirm}
            onChange={(e) => onConfirm(e.target.value)}
          />
        )}
      </Field>
    </>
  );
}
