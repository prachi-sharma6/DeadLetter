import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { UserPlus } from 'lucide-react';
import {
  Badge,
  Button,
  CodeBlock,
  Dialog,
  ErrorState,
  Field,
  FormError,
  Loading,
  PageHeader,
  Section,
  Table,
  useToast,
} from '../components/ui';
import { ApiError, api, errorMessage } from '../lib/api';
import { timeAgo } from '../lib/format';
import { can, useMe, useScope } from '../lib/session';
import type { CreatedInvite, Invite, Member, MemberRole } from '../lib/types';

const ROLE_HELP: Record<MemberRole, string> = {
  OWNER: 'Everything, including deleting the organization',
  ADMIN: 'Manage members, projects, keys, policies and settings',
  MEMBER: 'Retry, replay and cancel jobs',
  VIEWER: 'Read only',
};

export default function Members() {
  const { orgId = '' } = useParams();
  const { org } = useScope();
  const me = useMe();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const role = org?.role;
  const isAdmin = can(role, 'ADMIN');
  const members = useQuery({
    queryKey: ['org', orgId, 'members'],
    queryFn: () => api<Member[]>(`/orgs/${orgId}/members`),
  });
  const invites = useQuery({
    queryKey: ['org', orgId, 'invites'],
    queryFn: () => api<Invite[]>(`/orgs/${orgId}/invites`),
    enabled: isAdmin,
  });
  const [inviting, setInviting] = useState(false);
  const [transfer, setTransfer] = useState<Member | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: ['org', orgId] });
  const changeRole = useMutation({
    mutationFn: ({ id, role }: { id: string; role: MemberRole }) =>
      api(`/orgs/${orgId}/members/${id}`, { method: 'PATCH', body: { role } }),
    onSuccess: () => {
      toast('Role changed');
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const remove = useMutation({
    mutationFn: (m: Member) => api(`/orgs/${orgId}/members/${m.membershipId}`, { method: 'DELETE' }),
    onSuccess: async (_r, m) => {
      if (m.user.id === me.data?.user.id) {
        await qc.invalidateQueries({ queryKey: ['me'] });
        void navigate('/');
      } else {
        toast('Member removed');
        refresh();
      }
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const revokeInvite = useMutation({
    mutationFn: (id: string) => api(`/orgs/${orgId}/invites/${id}`, { method: 'DELETE' }),
    onSuccess: refresh,
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const doTransfer = useMutation({
    mutationFn: (m: Member) =>
      api(`/orgs/${orgId}/transfer-ownership`, { method: 'POST', body: { membershipId: m.membershipId } }),
    onSuccess: async () => {
      setTransfer(null);
      toast('Ownership transferred');
      await qc.invalidateQueries({ queryKey: ['me'] });
      refresh();
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });

  return (
    <>
      <PageHeader
        title="Members"
        description={org ? `People in ${org.name}. Free plan: up to 5 members.` : undefined}
        actions={
          isAdmin && (
            <Button variant="primary" onClick={() => setInviting(true)}>
              <UserPlus aria-hidden className="h-4 w-4" /> Invite
            </Button>
          )
        }
      />
      <div className="flex flex-col gap-5">
        <div className="card">
          {members.isPending && <Loading />}
          {members.isError && <ErrorState error={members.error} onRetry={() => void members.refetch()} />}
          {members.data && (
            <Table label="Members">
              <thead>
                <tr>
                  <th className="th">Name</th>
                  <th className="th">Role</th>
                  <th className="th hidden sm:table-cell">Joined</th>
                  <th className="th">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {members.data.map((m) => {
                  const self = m.user.id === me.data?.user.id;
                  const editable = isAdmin && m.role !== 'OWNER' && !self && (role === 'OWNER' || m.role !== 'ADMIN');
                  return (
                    <tr key={m.membershipId}>
                      <td className="td">
                        <span className="font-medium">{m.user.name}</span> {self && <Badge>you</Badge>}
                        <span className="block text-xs text-muted">{m.user.email}</span>
                      </td>
                      <td className="td">
                        {editable ? (
                          <>
                            <label className="sr-only" htmlFor={`role-${m.membershipId}`}>
                              Role of {m.user.name}
                            </label>
                            <select
                              id={`role-${m.membershipId}`}
                              className="input w-auto py-1"
                              value={m.role}
                              onChange={(e) =>
                                changeRole.mutate({ id: m.membershipId, role: e.target.value as MemberRole })
                              }
                            >
                              {(['ADMIN', 'MEMBER', 'VIEWER'] as const).map((r) => (
                                <option key={r} value={r} disabled={r === 'ADMIN' && role !== 'OWNER'}>
                                  {r.toLowerCase()}
                                </option>
                              ))}
                            </select>
                          </>
                        ) : (
                          <span title={ROLE_HELP[m.role]}>{m.role.toLowerCase()}</span>
                        )}
                      </td>
                      <td className="td hidden text-xs text-muted sm:table-cell">{timeAgo(m.joinedAt)}</td>
                      <td className="td">
                        <div className="flex justify-end gap-1">
                          {role === 'OWNER' && !self && (
                            <Button size="sm" variant="ghost" onClick={() => setTransfer(m)}>
                              Make owner
                            </Button>
                          )}
                          {(editable || (self && m.role !== 'OWNER')) && (
                            <Button size="sm" variant="ghost" onClick={() => remove.mutate(m)}>
                              {self ? 'Leave' : 'Remove'}
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </div>

        {isAdmin && (
          <Section title="Pending invitations">
            {invites.data?.length === 0 && <p className="text-sm text-muted">No pending invitations.</p>}
            <ul className="flex flex-col divide-y divide-line">
              {invites.data?.map((i) => (
                <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
                  <span>
                    {i.email} <Badge>{i.role.toLowerCase()}</Badge>
                    <span className="block text-xs text-muted">expires {timeAgo(i.expiresAt)}</span>
                  </span>
                  <Button size="sm" variant="ghost" onClick={() => revokeInvite.mutate(i.id)}>
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          </Section>
        )}

        <Section title="What each role can do">
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            {(Object.keys(ROLE_HELP) as MemberRole[]).map((r) => (
              <div key={r}>
                <dt className="font-medium">{r.toLowerCase()}</dt>
                <dd className="text-muted">{ROLE_HELP[r]}</dd>
              </div>
            ))}
          </dl>
        </Section>
      </div>
      {inviting && <InviteDialog orgId={orgId} canInviteAdmin={role === 'OWNER'} onClose={() => setInviting(false)} />}
      {transfer && (
        <Dialog
          open
          onClose={() => setTransfer(null)}
          title={`Make ${transfer.user.name} the owner?`}
          footer={
            <>
              <Button onClick={() => setTransfer(null)}>Cancel</Button>
              <Button variant="danger" loading={doTransfer.isPending} onClick={() => doTransfer.mutate(transfer)}>
                Transfer ownership
              </Button>
            </>
          }
        >
          <p className="text-sm">
            You become an admin. Only the new owner can delete the organization or manage admins.
          </p>
        </Dialog>
      )}
    </>
  );
}

function InviteDialog({
  orgId,
  canInviteAdmin,
  onClose,
}: {
  orgId: string;
  canInviteAdmin: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MemberRole>('MEMBER');
  const invite = useMutation({
    mutationFn: () => api<CreatedInvite>(`/orgs/${orgId}/invites`, { method: 'POST', body: { email, role } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['org', orgId, 'invites'] }),
  });
  const fields = invite.error instanceof ApiError ? invite.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    invite.mutate();
  };
  const link =
    invite.data && 'inviteUrl' in invite.data ? (invite.data as { inviteUrl?: string }).inviteUrl : undefined;
  return (
    <Dialog open onClose={onClose} title="Invite a teammate">
      {invite.isSuccess ? (
        <div className="flex flex-col gap-3 text-sm">
          {link ? (
            <>
              <p>Email is not set up on this server, so send this link to {email} yourself. It works for 7 days.</p>
              <CodeBlock code={link} label="invitation link" />
            </>
          ) : (
            <p>We emailed an invitation to {email}. It works for 7 days.</p>
          )}
          <div className="flex justify-end">
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </div>
        </div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FormError message={invite.error && !Object.keys(fields).length ? invite.error.message : null} />
          <Field label="Email" error={fields.email}>
            {(a) => (
              <input
                {...a}
                className="input"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            )}
          </Field>
          <Field label="Role" hint={ROLE_HELP[role]} error={fields.role}>
            {(a) => (
              <select {...a} className="input" value={role} onChange={(e) => setRole(e.target.value as MemberRole)}>
                {canInviteAdmin && <option value="ADMIN">admin</option>}
                <option value="MEMBER">member</option>
                <option value="VIEWER">viewer</option>
              </select>
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            <Button type="submit" variant="primary" loading={invite.isPending}>
              Send invitation
            </Button>
          </div>
        </form>
      )}
    </Dialog>
  );
}
