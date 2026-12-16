import { useQuery } from '@tanstack/react-query';
import { useParams } from 'react-router';
import { ApiError, api } from './api';
import type { Me, MemberRole, OrgSummary, Project } from './types';

/** The signed-in user (null when signed out). Shared by every page. */
export function useMe() {
  return useQuery({
    queryKey: ['me'],
    queryFn: async () => {
      try {
        return await api<Me>('/auth/me');
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        throw err;
      }
    },
    staleTime: 60_000,
  });
}

export function useOrgProjects(orgId: string | undefined) {
  return useQuery({
    queryKey: ['org', orgId, 'projects'],
    queryFn: () => api<Project[]>(`/orgs/${orgId}/projects`),
    enabled: Boolean(orgId),
  });
}

const RANK: Record<MemberRole, number> = { VIEWER: 0, MEMBER: 1, ADMIN: 2, OWNER: 3 };
export const can = (role: MemberRole | undefined, needed: MemberRole) => Boolean(role && RANK[role] >= RANK[needed]);

/** The organization and project in the URL, with the user's role (for hiding actions they cannot take). */
export function useScope() {
  const { orgId = '', projectId = '' } = useParams();
  const me = useMe();
  const org: OrgSummary | undefined = me.data?.orgs.find((o) => o.id === orgId);
  const projects = useOrgProjects(orgId || undefined);
  const project = projects.data?.find((p) => p.id === projectId);
  return { orgId, projectId, org, project, role: org?.role, me: me.data ?? null };
}

/** Base path of the current project's pages. */
export const projectPath = (orgId: string, projectId: string, rest = '') => `/o/${orgId}/p/${projectId}${rest}`;

const LAST = 'dl-last-project';
export function rememberProject(orgId: string, projectId: string) {
  try {
    localStorage.setItem(LAST, JSON.stringify({ orgId, projectId }));
  } catch {
    // storage unavailable; the home page falls back to the first project
  }
}
export function lastProject(): { orgId: string; projectId: string } | null {
  try {
    const v = JSON.parse(localStorage.getItem(LAST) ?? 'null') as { orgId: string; projectId: string } | null;
    return v?.orgId && v.projectId ? v : null;
  } catch {
    return null;
  }
}
