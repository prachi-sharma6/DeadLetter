import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { FormError, Loading } from '../../components/ui';
import { api } from '../../lib/api';

export default function VerifyEmail() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const qc = useQueryClient();
  const { mutate, isPending, isError, isSuccess, error } = useMutation({
    mutationFn: () => api('/auth/verify-email', { method: 'POST', body: { token } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['me'] }),
  });
  const started = useRef(false);
  useEffect(() => {
    // Tokens are single-use: never submit twice (React StrictMode runs effects twice in development).
    if (token && !started.current) {
      started.current = true;
      mutate();
    }
  }, [token, mutate]);
  return (
    <AuthLayout title="Verify your email">
      {!token && <FormError message="This link is incomplete. Open the link from the email again." />}
      {isPending && <Loading label="Verifying…" />}
      {isError && <FormError message={error.message} />}
      {isSuccess && (
        <p role="status" className="text-sm">
          Your email is verified.{' '}
          <Link className="link" to="/">
            Continue to DeadLetter
          </Link>
        </p>
      )}
    </AuthLayout>
  );
}
