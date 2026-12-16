import { useEffect, useRef } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { AuthLayout } from '../../components/AuthLayout';
import { FormError, Loading } from '../../components/ui';
import { api } from '../../lib/api';

/** Reached from an invitation link. Signing in happens first (RequireAuth), then the invitation is accepted. */
export default function AcceptInvite() {
  const [params] = useSearchParams();
  const token = params.get('token') ?? '';
  const navigate = useNavigate();
  const qc = useQueryClient();
  const { mutate, isPending, isError, error } = useMutation({
    mutationFn: () => api<{ orgId: string; orgName: string }>('/invites/accept', { method: 'POST', body: { token } }),
    onSuccess: async (r) => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      void navigate(`/o/${r.orgId}/projects`, { replace: true });
    },
  });
  const started = useRef(false);
  useEffect(() => {
    if (token && !started.current) {
      started.current = true;
      mutate();
    }
  }, [token, mutate]);
  return (
    <AuthLayout title="Join organization">
      {!token && <FormError message="This invitation link is incomplete." />}
      {isPending && <Loading label="Accepting invitation…" />}
      {isError && (
        <div className="flex flex-col gap-3">
          <FormError message={error.message} />
          <Link className="link text-sm" to="/">
            Go to DeadLetter
          </Link>
        </div>
      )}
    </AuthLayout>
  );
}
