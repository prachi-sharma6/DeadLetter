import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { Button, Field, FormError } from '../../components/ui';
import { ApiError, api } from '../../lib/api';

export default function ForgotPassword() {
  const [email, setEmail] = useState('');
  const send = useMutation({ mutationFn: () => api('/auth/forgot-password', { method: 'POST', body: { email } }) });
  const fields = send.error instanceof ApiError ? send.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    send.mutate();
  };
  return (
    <AuthLayout
      title="Reset your password"
      footer={
        <Link className="link" to="/login">
          Back to sign in
        </Link>
      }
    >
      {send.isSuccess ? (
        <p role="status" className="text-sm">
          If an account exists for <strong>{email}</strong>, we sent it a link to choose a new password. The link works
          for one hour.
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <FormError message={send.error && !Object.keys(fields).length ? send.error.message : null} />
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
          <Button type="submit" variant="primary" loading={send.isPending}>
            Email me a reset link
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
