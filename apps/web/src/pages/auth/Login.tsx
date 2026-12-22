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
  const login = useMutation({
    mutationFn: () => api('/auth/login', { method: 'POST', body: { email, password } }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['me'] }); // the cached "signed out" must not survive into the next page
      void navigate(safeNext(params.get('next')), { replace: true });
    },
  });
  const fields = login.error instanceof ApiError ? login.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    login.mutate();
  };
  const next = params.get('next');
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
