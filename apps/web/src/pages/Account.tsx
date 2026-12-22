import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from 'react-router';
import { NewPasswordFields, PasswordInput, localPasswordErrors, passwordReady } from '../components/PasswordFields';
import { TwoStepSection } from '../components/TwoStepSection';
import { Badge, Button, Dialog, Field, FormError, Loading, PageHeader, Section, useToast } from '../components/ui';
import { ApiError, api, errorMessage } from '../lib/api';
import { timeAgo } from '../lib/format';
import { useMe } from '../lib/session';
import type { Session } from '../lib/types';

export default function Account() {
  const me = useMe();
  if (!me.data) return <Loading />;
  return (
    <>
      <PageHeader title="Account" description={me.data.user.email} />
      <div className="flex flex-col gap-5">
        {me.data.orgs.length === 0 && (
          <p role="status" className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm">
            You are not a member of any organization. Accept an invitation, or create a new account workspace by signing
            up again.
          </p>
        )}
        <Organizations />
        <Profile key={me.data.user.name} name={me.data.user.name} />
        <Password hasPassword={me.data.user.hasPassword} googleLinked={me.data.user.googleLinked} />
        <TwoStepSection hasPassword={me.data.user.hasPassword} />
        <Sessions />
        <DataAndDeletion
          hasPassword={me.data.user.hasPassword}
          mfaEnabled={me.data.user.mfaEnabled}
          email={me.data.user.email}
        />
      </div>
    </>
  );
}

function Organizations() {
  const me = useMe();
  return (
    <Section title="Organizations">
      <ul className="flex flex-col divide-y divide-line">
        {me.data?.orgs.map((o) => (
          <li key={o.id} className="flex items-center justify-between gap-2 py-2 text-sm">
            <Link className="link" to={`/o/${o.id}/projects`}>
              {o.name}
            </Link>
            <span className="text-xs text-muted">
              {o.role.toLowerCase()} · {o.projects} projects · {o.members} members
            </span>
          </li>
        ))}
      </ul>
    </Section>
  );
}

function Profile({ name: initial }: { name: string }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(initial);
  const save = useMutation({
    mutationFn: () => api('/auth/me', { method: 'PATCH', body: { name } }),
    onSuccess: () => {
      toast('Profile saved');
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const fields = save.error instanceof ApiError ? save.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutate();
  };
  return (
    <Section title="Profile">
      <form onSubmit={submit} className="flex max-w-md flex-col gap-3">
        <Field label="Name" error={fields.name}>
          {(a) => (
            <input
              {...a}
              className="input"
              autoComplete="name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          )}
        </Field>
        <div>
          <Button type="submit" variant="primary" loading={save.isPending}>
            Save
          </Button>
        </div>
      </form>
    </Section>
  );
}

function Password({ hasPassword, googleLinked }: { hasPassword: boolean; googleLinked: boolean }) {
  const toast = useToast();
  const qc = useQueryClient();
  const empty = { currentPassword: '', newPassword: '', confirmPassword: '' };
  const [f, setF] = useState(empty);
  const [tried, setTried] = useState(false);
  const change = useMutation({
    mutationFn: () => api('/auth/change-password', { method: 'POST', body: f }),
    onSuccess: () => {
      toast(
        hasPassword
          ? 'Password changed. Other devices were signed out.'
          : 'Password set. Other devices were signed out.',
      );
      setF(empty);
      setTried(false);
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const fields = change.error instanceof ApiError ? change.error.fields : {};
  const local = tried ? localPasswordErrors(f.newPassword, f.confirmPassword) : {};
  const sameAsCurrent = tried && hasPassword && f.newPassword !== '' && f.newPassword === f.currentPassword;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setTried(true);
    if (passwordReady(f.newPassword, f.confirmPassword) && !(hasPassword && f.newPassword === f.currentPassword)) {
      change.mutate();
    }
  };
  return (
    <Section
      title="Password"
      description={
        hasPassword
          ? `Changing it signs out every other device.${googleLinked ? ' You can also sign in with Google.' : ''}`
          : 'You sign in with Google. Set a password if you also want to sign in with your email.'
      }
    >
      <form onSubmit={submit} className="flex max-w-md flex-col gap-3">
        <FormError message={change.error && !Object.keys(fields).length ? change.error.message : null} />
        {hasPassword && (
          <Field label="Current password" error={fields.currentPassword}>
            {(a) => (
              <PasswordInput
                {...a}
                autoComplete="current-password"
                value={f.currentPassword}
                onChange={(e) => setF({ ...f, currentPassword: e.target.value })}
              />
            )}
          </Field>
        )}
        <NewPasswordFields
          label="New password"
          password={f.newPassword}
          confirm={f.confirmPassword}
          onPassword={(v) => setF((x) => ({ ...x, newPassword: v }))}
          onConfirm={(v) => setF((x) => ({ ...x, confirmPassword: v }))}
          errors={{
            password:
              local.password ??
              (sameAsCurrent ? 'Must be different from your current password' : undefined) ??
              fields.newPassword,
            confirm: local.confirm ?? fields.confirmPassword,
          }}
        />
        <div>
          <Button type="submit" variant="primary" loading={change.isPending}>
            {hasPassword ? 'Change password' : 'Set password'}
          </Button>
        </div>
      </form>
    </Section>
  );
}

function Sessions() {
  const qc = useQueryClient();
  const toast = useToast();
  const sessions = useQuery({ queryKey: ['sessions'], queryFn: () => api<Session[]>('/auth/sessions') });
  const refresh = () => void qc.invalidateQueries({ queryKey: ['sessions'] });
  const revoke = useMutation({
    mutationFn: (id: string) => api(`/auth/sessions/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const revokeOthers = useMutation({
    mutationFn: () => api<{ revoked: number }>('/auth/sessions/revoke-others', { method: 'POST', body: {} }),
    onSuccess: (r) => {
      toast(`Signed out ${r.revoked} other device${r.revoked === 1 ? '' : 's'}`);
      refresh();
    },
  });
  return (
    <Section
      title="Signed-in devices"
      actions={
        <Button size="sm" loading={revokeOthers.isPending} onClick={() => revokeOthers.mutate()}>
          Sign out everywhere else
        </Button>
      }
    >
      {sessions.isPending && <Loading />}
      <ul className="flex flex-col divide-y divide-line">
        {sessions.data?.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
            <span className="min-w-0">
              <span className="block max-w-xl truncate">{s.userAgent ?? 'Unknown device'}</span>
              <span className="text-xs text-muted">
                {s.ip ?? 'unknown address'} · active {timeAgo(s.lastSeenAt)}
              </span>
            </span>
            {s.current ? (
              <Badge tone="ok">This device</Badge>
            ) : (
              <Button
                size="sm"
                variant="ghost"
                aria-label={`Sign out device ${s.userAgent ?? s.id}`}
                onClick={() => revoke.mutate(s.id)}
              >
                Sign out
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Section>
  );
}

function DataAndDeletion({
  hasPassword,
  mfaEnabled,
  email,
}: {
  hasPassword: boolean;
  mfaEnabled: boolean;
  email: string;
}) {
  const [deleting, setDeleting] = useState(false);
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const remove = useMutation({
    mutationFn: () => api('/auth/me', { method: 'DELETE', body: mfaEnabled ? { password, code } : { password } }),
    onSuccess: () => {
      qc.clear();
      void navigate('/login');
    },
  });
  return (
    <Section title="Your data" description="Download everything stored about you, or delete your account.">
      <div className="flex flex-wrap gap-2">
        <a
          className="inline-flex items-center rounded-md border border-line px-3.5 py-2 text-sm font-medium hover:bg-panel-2"
          href="/api/auth/me/export"
          download
        >
          Download my data (JSON)
        </a>
        <Button variant="danger" onClick={() => setDeleting(true)}>
          Delete account
        </Button>
      </div>
      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete your account?"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button
              variant="danger"
              loading={remove.isPending}
              disabled={!password || (mfaEnabled && !code)}
              onClick={() => remove.mutate()}
            >
              Delete my account
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Organizations where you are the only member are deleted with it. If you own an organization with other
            members, transfer ownership first.
          </p>
          <Field label={hasPassword ? 'Your password' : `Type your email (${email}) to confirm`}>
            {(a) => (
              <input
                {...a}
                className="input"
                type={hasPassword ? 'password' : 'email'}
                autoComplete={hasPassword ? 'current-password' : 'off'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            )}
          </Field>
          {mfaEnabled && (
            <Field label="Code from your authenticator app (or a recovery code)">
              {(a) => (
                <input
                  {...a}
                  className="input font-mono tracking-widest"
                  autoComplete="one-time-code"
                  maxLength={20}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                />
              )}
            </Field>
          )}
          <FormError message={remove.error ? errorMessage(remove.error) : null} />
        </div>
      </Dialog>
    </Section>
  );
}
