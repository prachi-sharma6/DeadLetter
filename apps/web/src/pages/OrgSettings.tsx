import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { Button, Dialog, Field, FormError, Loading, PageHeader, Section, useToast } from '../components/ui';
import { ApiError, api, errorMessage } from '../lib/api';
import { can, useScope } from '../lib/session';
import type { OrgSummary } from '../lib/types';

export default function OrgSettings() {
  const { orgId = '' } = useParams();
  const { org } = useScope();
  if (!org) return <Loading />;
  // Keyed by name: a rename elsewhere resets the form instead of syncing state in an effect.
  return <OrgSettingsForm key={`${org.id}:${org.name}`} orgId={orgId} org={org} />;
}

function OrgSettingsForm({ orgId, org }: { orgId: string; org: OrgSummary }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [name, setName] = useState(org.name);
  const [deleting, setDeleting] = useState(false);
  const [confirm, setConfirm] = useState('');
  const rename = useMutation({
    mutationFn: () => api(`/orgs/${orgId}`, { method: 'PATCH', body: { name } }),
    onSuccess: () => {
      toast('Organization renamed');
      void qc.invalidateQueries({ queryKey: ['me'] });
    },
  });
  const remove = useMutation({
    mutationFn: () => api(`/orgs/${orgId}`, { method: 'DELETE', body: { confirmName: confirm } }),
    onSuccess: async () => {
      await qc.invalidateQueries({ queryKey: ['me'] });
      void navigate('/');
    },
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  const fields = rename.error instanceof ApiError ? rename.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    rename.mutate();
  };
  return (
    <>
      <PageHeader
        title="Organization settings"
        description={`Plan: ${org.plan.toLowerCase()} · your role: ${org.role.toLowerCase()}`}
      />
      <div className="flex flex-col gap-5">
        <Section title="Name">
          <form onSubmit={submit} className="flex max-w-md flex-col gap-3">
            <FormError message={rename.error && !Object.keys(fields).length ? rename.error.message : null} />
            <Field label="Organization name" error={fields.name}>
              {(a) => (
                <input
                  {...a}
                  className="input"
                  disabled={!can(org.role, 'ADMIN')}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              )}
            </Field>
            {can(org.role, 'ADMIN') && (
              <div>
                <Button type="submit" variant="primary" loading={rename.isPending}>
                  Save
                </Button>
              </div>
            )}
          </form>
        </Section>
        {org.role === 'OWNER' && (
          <Section
            title="Delete organization"
            description="Deletes every project, job, key and member of this organization. This cannot be undone."
          >
            <Button variant="danger" onClick={() => setDeleting(true)}>
              Delete organization
            </Button>
          </Section>
        )}
      </div>
      <Dialog
        open={deleting}
        onClose={() => setDeleting(false)}
        title="Delete this organization?"
        footer={
          <>
            <Button onClick={() => setDeleting(false)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={confirm !== org.name}
              loading={remove.isPending}
              onClick={() => remove.mutate()}
            >
              Delete forever
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-3 text-sm">
          <p>
            Type <strong>{org.name}</strong> to confirm.
          </p>
          <Field label="Organization name">
            {(a) => <input {...a} className="input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />}
          </Field>
        </div>
      </Dialog>
    </>
  );
}
