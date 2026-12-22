import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { GoogleSignIn, LegalNote } from '../../components/GoogleButton';
import { NewPasswordFields, localPasswordErrors, passwordReady } from '../../components/PasswordFields';
import { Button, Field, FormError } from '../../components/ui';
import { ApiError, api } from '../../lib/api';
import { safeNext } from './Login';

export default function Signup() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState({ name: '', email: '', password: '', confirmPassword: '' });
  const [tried, setTried] = useState(false);
  const signup = useMutation({
    mutationFn: () => api('/auth/signup', { method: 'POST', body: form }),
    onSuccess: () => {
      qc.removeQueries({ queryKey: ['me'] }); // the cached "signed out" must not survive into the next page
      void navigate(safeNext(params.get('next')), { replace: true });
    },
  });
  const fields = signup.error instanceof ApiError ? signup.error.fields : {};
  const local = tried ? localPasswordErrors(form.password, form.confirmPassword) : {};
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (passwordReady(form.password, form.confirmPassword)) signup.mutate();
  };
  const next = params.get('next');
  return (
    <AuthLayout
      title="Create your account"
      subtitle="Free plan: 3 projects, 5 teammates and 5,000 jobs per project per day."
      footer={
        <>
          Already have an account?{' '}
          <Link className="link" to={`/login${next ? `?next=${encodeURIComponent(next)}` : ''}`}>
            Sign in
          </Link>
        </>
      }
    >
      <GoogleSignIn next={next} />
      <form onSubmit={submit} className="mt-4 flex flex-col gap-4" noValidate>
        <FormError message={signup.error && !Object.keys(fields).length ? signup.error.message : null} />
        <Field label="Name" error={fields.name}>
          {(a) => (
            <input {...a} className="input" autoComplete="name" required value={form.name} onChange={set('name')} />
          )}
        </Field>
        <Field label="Email" error={fields.email}>
          {(a) => (
            <input
              {...a}
              className="input"
              type="email"
              autoComplete="email"
              required
              value={form.email}
              onChange={set('email')}
            />
          )}
        </Field>
        <NewPasswordFields
          password={form.password}
          confirm={form.confirmPassword}
          onPassword={(v) => setForm((f) => ({ ...f, password: v }))}
          onConfirm={(v) => setForm((f) => ({ ...f, confirmPassword: v }))}
          errors={{
            password: local.password ?? fields.password,
            confirm: local.confirm ?? fields.confirmPassword,
          }}
        />
        <Button type="submit" variant="primary" loading={signup.isPending}>
          Create account
        </Button>
        <LegalNote />
      </form>
    </AuthLayout>
  );
}
