import { useState, type FormEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { Plus } from 'lucide-react';
import { Button, Dialog, EmptyState, ErrorState, Field, FormError, Loading, PageHeader } from '../components/ui';
import { ApiError, api } from '../lib/api';
import { timeAgo } from '../lib/format';
import { can, projectPath, useOrgProjects, useScope } from '../lib/session';
import type { Project } from '../lib/types';

export default function Projects() {
  const { orgId = '' } = useParams();
  const { org } = useScope();
  const projects = useOrgProjects(orgId);
  const [creating, setCreating] = useState(false);
  const canCreate = can(org?.role, 'ADMIN');

  return (
    <>
      <PageHeader
        title="Projects"
        description={org ? `Projects in ${org.name}. Each project has its own jobs, keys and settings.` : undefined}
        actions={
          canCreate && (
            <Button variant="primary" onClick={() => setCreating(true)}>
              <Plus aria-hidden className="h-4 w-4" /> New project
            </Button>
          )
        }
      />
      {projects.isPending && <Loading />}
      {projects.isError && <ErrorState error={projects.error} onRetry={() => void projects.refetch()} />}
      {projects.data?.length === 0 && (
        <div className="card">
          <EmptyState
            title="Create your first project"
            description="A project is one app or service whose background jobs you want to monitor."
            action={
              canCreate ? (
                <Button variant="primary" onClick={() => setCreating(true)}>
                  Create project
                </Button>
              ) : (
                <p className="text-sm text-muted">Ask an admin of this organization to create one.</p>
              )
            }
          />
        </div>
      )}
      {!!projects.data?.length && (
        <ul className="grid gap-3 sm:grid-cols-2">
          {projects.data.map((p) => (
            <li key={p.id}>
              <Link to={projectPath(orgId, p.id)} className="card block p-4 hover:border-brand">
                <p className="font-medium">{p.name}</p>
                {p.description && <p className="mt-1 line-clamp-2 text-sm text-muted">{p.description}</p>}
                <p className="mt-3 text-xs text-muted">
                  {p.recoveryMode === 'PUSH' ? 'Push (webhook)' : 'Pull (agent)'} · created {timeAgo(p.createdAt)}
                </p>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <CreateProject orgId={orgId} open={creating} onClose={() => setCreating(false)} />
    </>
  );
}

function CreateProject({ orgId, open, onClose }: { orgId: string; open: boolean; onClose: () => void }) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const qc = useQueryClient();
  const navigate = useNavigate();
  const create = useMutation({
    mutationFn: () => api<Project>(`/orgs/${orgId}/projects`, { method: 'POST', body: { name, description } }),
    onSuccess: async (p) => {
      await qc.invalidateQueries({ queryKey: ['org', orgId] });
      await qc.invalidateQueries({ queryKey: ['me'] });
      onClose();
      void navigate(projectPath(orgId, p.id, '/docs'));
    },
  });
  const fields = create.error instanceof ApiError ? create.error.fields : {};
  const submit = (e: FormEvent) => {
    e.preventDefault();
    create.mutate();
  };
  return (
    <Dialog open={open} onClose={onClose} title="New project">
      <form id="create-project" onSubmit={submit} className="flex flex-col gap-4">
        <FormError message={create.error && !Object.keys(fields).length ? create.error.message : null} />
        <Field label="Name" error={fields.name}>
          {(a) => <input {...a} className="input" required value={name} onChange={(e) => setName(e.target.value)} />}
        </Field>
        <Field label="Description (optional)" error={fields.description}>
          {(a) => (
            <textarea
              {...a}
              className="input"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={create.isPending}>
            Create project
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
