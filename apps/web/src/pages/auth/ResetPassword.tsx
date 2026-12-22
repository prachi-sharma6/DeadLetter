import { useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { NewPasswordFields, localPasswordErrors, passwordReady } from '../../components/PasswordFields';
import { Button, FormError } from '../../components/ui';
import { ApiError, api } from '../../lib/api';

export default function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [tried, setTried] = useState(false);
  const reset = useMutation({
    mutationFn: () => api('/auth/reset-password', { method: 'POST', body: { token, password, confirmPassword } }),
  });
  const fields = reset.error instanceof ApiError ? reset.error.fields : {};
  const local = tried ? localPasswordErrors(password, confirmPassword) : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (passwordReady(password, confirmPassword)) reset.mutate();
  };
  const formError = !token
    ? 'This link is incomplete. Open the link from the email again.'
    : reset.error && !fields.password && !fields.confirmPassword
      ? reset.error.message
      : null;
  return (
    <AuthLayout
      title="Choose a new password"
      footer={
        <Link className="link" to="/login">
          Back to sign in
        </Link>
      }
    >
      {reset.isSuccess ? (
        <p role="status" className="text-sm">
          Your password was changed and every device was signed out.{' '}
          <Link className="link" to="/login">
            Sign in
          </Link>
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
          <FormError message={formError} />
          <NewPasswordFields
            label="New password"
            password={password}
            confirm={confirmPassword}
            onPassword={setPassword}
            onConfirm={setConfirmPassword}
            errors={{ password: local.password ?? fields.password, confirm: local.confirm ?? fields.confirmPassword }}
          />
          <Button type="submit" variant="primary" disabled={!token} loading={reset.isPending}>
            Set password
          </Button>
        </form>
      )}
    </AuthLayout>
  );
}
