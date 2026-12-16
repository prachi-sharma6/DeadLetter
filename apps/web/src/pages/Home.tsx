import { Navigate } from 'react-router';
import { Loading } from '../components/ui';
import { lastProject, projectPath, useMe, useOrgProjects } from '../lib/session';

/** Sends the user to the project they used last, or their first project, or to create one. */
export default function Home() {
  const me = useMe();
  const last = lastProject();
  const lastStillMine = last && me.data?.orgs.some((o) => o.id === last.orgId);
  const orgId = lastStillMine ? last.orgId : me.data?.orgs[0]?.id;
  const projects = useOrgProjects(orgId);

  if (!orgId) return <Navigate to="/account" replace />;
  if (projects.isPending) return <Loading />;
  const target = (lastStillMine && projects.data?.find((p) => p.id === last.projectId)) || projects.data?.[0] || null;
  return <Navigate to={target ? projectPath(orgId, target.id) : `/o/${orgId}/projects`} replace />;
}
