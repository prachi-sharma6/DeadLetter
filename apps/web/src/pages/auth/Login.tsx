import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { GoogleSignIn, LegalNote, googleErrorMessage } from '../../components/GoogleButton';
import { PasswordInput } from '../../components/PasswordFields';
import { Button, Field, FormError } from '../../components/ui';
import { ApiError, api } from '../../lib/api';

/** Only same-site paths are followed after sign-in (no open redirect). */
export const safeNext = (next: string | null) => (next?.startsWith('/') && !next.startsWith('//') ? next : '/');

export default function Login() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  // Two-step sign-in: after a correct password (or coming back from Google with ?mfa=1) the code is asked for.
  const [step, setStep] = useState<'password' | 'code'>(params.get('mfa') === '1' ? 'code' : 'password');
  const done = () => {
    qc.removeQueries({ queryKey: ['me'] }); // the cached "signed out" must not survive into the next page
    void navigate(safeNext(params.get('next')), { replace: true });
  };
  const login = useMutation({
    mutationFn: () => api<{ mfaRequired: boolean }>('/auth/login', { method: 'POST', body: { email, password } }),
    onSuccess: (r) => {
      if (r.mfaRequired) {
        setPassword('');
        setStep('code');
      } else done();
    },
  });
  const fields = login.error instanceof ApiError ? login.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };
  const next = params.get('next');
  if (step === 'code') {
    return (
      <SecondStep
        onDone={done}
        onRestart={() => {
          setStep('password');
          login.reset();
        }}
      />
    );
  }
  return (
    <AuthLayout
      title="Sign in"
      subtitle="Monitor and recover your background jobs."
      footer={
        <>
          New here?{' '}
          <Link className="link" to={`/signup${next ? `?next=${encodeURIComponent(next)}` : ''}`}>
            Create an account
          </Link>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        <FormError message={googleErrorMessage(params.get('google'))} />
        <GoogleSignIn next={next} />
      </div>
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4" noValidate>
        <FormError message={login.error && !Object.keys(fields).length ? login.error.message : null} />
        <Field label="Email" error={fields.email}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          )}
        </Field>
        <Field label="Password" error={fields.password}>
          {(a) => (
            <PasswordInput
              {...a}
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          )}
        </Field>
        <Button type="submit" variant="primary" loading={login.isPending}>
          Sign in
        </Button>
        <Link className="link text-center text-sm" to="/forgot-password">
          Forgot your password?
        </Link>
        <LegalNote />
      </form>
    </AuthLayout>
  );
}

/** "Enter the code from your authenticator app", or a recovery code. */
function SecondStep({ onDone, onRestart }: { onDone: () => void; onRestart: () => void }) {
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const verify = useMutation({
    mutationFn: () =>
      api<{ usedRecoveryCode: boolean; recoveryCodesLeft?: number }>('/auth/login/mfa', {
        method: 'POST',
        body: { code },
      }),
    onSuccess: (r) => {
      if (r.usedRecoveryCode && (r.recoveryCodesLeft ?? 0) <= 3) {
        // Show this before leaving: running out of recovery codes means a lost phone becomes a locked account.
        setNotice(
          `Signed in with a recovery code. You have ${r.recoveryCodesLeft ?? 0} left: make new ones on your account page.`,
        );
        setTimeout(onDone, 3500);
      } else onDone();
    },
  });
  const err = verify.error instanceof ApiError ? verify.error : null;
  const expired = err?.code === 'UNAUTHENTICATED';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    verify.mutate();
  };
  return (
    <AuthLayout
      title="Two-step sign-in"
      subtitle={
        recovery
          ? 'Enter one of the recovery codes you saved when you turned on two-step sign-in.'
          : 'Enter the 6-digit code from your authenticator app.'
      }
      footer={
        <button type="button" className="link" onClick={onRestart}>
          Back to sign in
        </button>
      }
    >
      {notice ? (
        <p role="status" className="text-sm">
          {notice}
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <FormError message={err && (expired || !err.fields.code) ? err.message : null} />
          {!expired && (
            <>
              <Field label={recovery ? 'Recovery code' : 'Authentication code'} error={err?.fields.code}>
                {(a) => (
                  <input
                    {...a}
                    className="input font-mono tracking-widest"
                    autoComplete="one-time-code"
                    inputMode={recovery ? 'text' : 'numeric'}
                    pattern={recovery ? undefined : '[0-9]*'}
                    maxLength={recovery ? 20 : 6}
                    placeholder={recovery ? 'xxxxx-xxxxx' : '123456'}
                    autoFocus
                    required
                    value={code}
                    onChange={(e) => setCode(recovery ? e.target.value : e.target.value.replace(/\D/g, ''))}
                  />
                )}
              </Field>
              <Button type="submit" variant="primary" loading={verify.isPending}>
                Verify
              </Button>
              <button
                type="button"
                className="link text-center text-sm"
                onClick={() => {
                  setRecovery((r) => !r);
                  setCode('');
                  verify.reset();
                }}
              >
                {recovery ? 'Use the authenticator app instead' : 'Lost your phone? Use a recovery code'}
              </button>
            </>
          )}
          {expired && (
            <Button type="button" variant="primary" onClick={onRestart}>
              Sign in again
            </Button>
          )}
        </form>
      )}
    </AuthLayout>
  );
}
