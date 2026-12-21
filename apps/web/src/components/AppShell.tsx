import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import { BookOpen, ChevronDown, ChevronRight, LogOut, Monitor, Moon, Search, Sun } from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { number } from '../lib/format';
import { useLiveUpdates, type LiveState } from '../lib/live';
import { PAGES, pageForPath, pageHref, type PageInfo } from '../lib/pages';
import { can, lastProject, projectPath, rememberProject, useMe, useOrgProjects, useScope } from '../lib/session';
import { setTheme, useTheme, type ThemeChoice } from '../lib/theme';
import type { Overview } from '../lib/types';
import { CommandPalette, useJumpShortcut } from './CommandPalette';
import { Logo } from './Logo';
import { NotificationBell } from './Notifications';
import { Button, Loading, useToast } from './ui';

/** Pages behind sign-in. Unknown sessions are sent to /login and come back to where they were. */
export function RequireAuth() {
  const me = useMe();
  const location = useLocation();
  // While a cached "signed out" is being re-checked (e.g. right after signing in), wait instead of redirecting.
  if (me.isPending || (!me.data && me.isFetching)) return <Loading />;
  if (!me.data)
    return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  return <Outlet />;
}

/** Jobs that failed for good or ran out of retries in the current project (shared with the Overview page). */
function useAttention(projectId: string) {
  const overview = useQuery({
    queryKey: ['project', projectId, 'overview'],
    queryFn: () => api<Overview>(`/projects/${projectId}/overview`),
    enabled: Boolean(projectId),
  });
  const c = overview.data?.counts;
  return c ? c.FAILED + c.DEAD_LETTER : 0;
}

function TabLink({ page, to, badge }: { page: PageInfo; to: string; badge?: number }) {
  return (
    <NavLink
      to={to}
      end={page.id === 'overview'}
      title={page.summary}
      className={({ isActive }) =>
        `flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-3 text-sm font-medium whitespace-nowrap transition-colors ${
          isActive ? 'border-brand text-brand' : 'border-transparent text-muted hover:text-fg'
        }`
      }
    >
      {page.label}
      {badge ? (
        <span className="rounded-full bg-bad px-1.5 py-px text-[11px] leading-4 font-semibold text-white">
          {number(badge)}
          <span className="sr-only"> to review</span>
        </span>
      ) : null}
    </NavLink>
  );
}

/** Organization pages, in a small menu so the tab row stays about the project. Closes on navigation (remounted). */
function OrgMenu({ orgId, pages }: { orgId: string; pages: PageInfo[] }) {
  return (
    <details className="group relative">
      <summary className="flex cursor-pointer list-none items-center gap-1 rounded-lg px-2.5 py-1.5 text-sm font-medium text-muted hover:bg-panel-2 hover:text-fg [&::-webkit-details-marker]:hidden">
        Organization
        <ChevronDown aria-hidden className="h-3.5 w-3.5 transition-transform group-open:rotate-180" />
      </summary>
      <ul className="absolute right-0 z-40 mt-1 w-56 rounded-xl border border-line bg-panel p-1.5 shadow-lg">
        {pages.map((p) => (
          <li key={p.id}>
            <NavLink
              to={`/o/${orgId}${p.path}`}
              className={({ isActive }) =>
                `flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm ${isActive ? 'bg-brand-soft font-semibold text-brand' : 'hover:bg-panel-2'}`
              }
            >
              <span aria-hidden className="text-muted [&>svg]:h-4 [&>svg]:w-4">
                {p.icon}
              </span>
              {p.label}
            </NavLink>
          </li>
        ))}
      </ul>
    </details>
  );
}

function LiveBadge({ state }: { state: LiveState }) {
  const text = { connecting: 'Connecting', live: 'Live', offline: 'Reconnecting' }[state];
  const dot = { connecting: 'bg-muted', live: 'bg-ok', offline: 'bg-warn' }[state];
  return (
    <span
      className="hidden items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 text-xs text-muted sm:inline-flex"
      title="Pages refresh by themselves when jobs change"
    >
      <span aria-hidden className={`h-2 w-2 rounded-full ${dot} ${state === 'live' ? 'dl-pulse' : ''}`} />
      {text}
    </span>
  );
}

function ThemeSwitch() {
  const theme = useTheme();
  const options: [ThemeChoice, ReactNode, string][] = [
    ['light', <Sun key="l" className="h-4 w-4" />, 'Light theme'],
    ['dark', <Moon key="d" className="h-4 w-4" />, 'Dark theme'],
    ['system', <Monitor key="s" className="h-4 w-4" />, 'Follow system theme'],
  ];
  return (
    <div role="group" aria-label="Theme" className="flex overflow-hidden rounded-lg border border-line bg-panel">
      {options.map(([value, icon, label]) => (
        <button
          key={value}
          type="button"
          aria-label={label}
          title={label}
          aria-pressed={theme === value}
          onClick={() => setTheme(value)}
          className={`p-1.5 ${theme === value ? 'bg-panel-2 text-fg' : 'text-muted hover:text-fg'}`}
        >
          {icon}
        </button>
      ))}
    </div>
  );
}

/** Which organization and project the pages show. Visible labels, so it is clear what is being switched. */
function Switchers() {
  const { orgId, projectId } = useParams();
  const me = useMe();
  const projects = useOrgProjects(orgId);
  const navigate = useNavigate();
  return (
    <div className="flex min-w-0 items-center gap-2">
      <label className="sr-only" htmlFor="org-switch">
        Organization
      </label>
      <select
        id="org-switch"
        title="Organization"
        className="input w-auto max-w-40 min-w-0 px-2 py-1 text-[13px] font-medium"
        value={orgId ?? ''}
        onChange={(e) => void navigate(`/o/${e.target.value}/projects`)}
      >
        {!orgId && <option value="">Choose organization…</option>}
        {me.data?.orgs.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
      {orgId && (
        <>
          <span aria-hidden className="text-muted">
            /
          </span>
          <label className="sr-only" htmlFor="project-switch">
            Project
          </label>
          <select
            id="project-switch"
            title="Project"
            className="input w-auto max-w-48 min-w-0 px-2 py-1 text-[13px] font-medium"
            value={projectId ?? ''}
            onChange={(e) =>
              void navigate(e.target.value ? projectPath(orgId, e.target.value) : `/o/${orgId}/projects`)
            }
          >
            <option value="">{projects.data?.length ? 'All projects…' : 'No projects yet'}</option>
            {projects.data?.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </>
      )}
    </div>
  );
}

function JumpButton({ onOpen, compact }: { onOpen: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-keyshortcuts="Control+K"
      className={`flex items-center gap-2 rounded-lg border border-line bg-panel text-sm text-muted transition-colors hover:border-muted/50 hover:text-fg ${
        compact ? 'p-2' : 'w-full px-3 py-2'
      }`}
    >
      <Search aria-hidden className="h-4 w-4" />
      {compact ? <span className="sr-only">Jump to a page</span> : <span className="flex-1 text-left">Jump to…</span>}
      {!compact && (
        <kbd aria-hidden className="rounded border border-line bg-panel-2 px-1.5 text-[11px]">
          Ctrl K
        </kbd>
      )}
    </button>
  );
}

/** Where you are: organization › project › page (› one item), each step a link back. */
function Breadcrumbs() {
  const { orgId, projectId, org, project } = useScope();
  const location = useLocation();
  const match = pageForPath(location.pathname);
  const crumbs: { label: string; to?: string }[] = [];
  if (match?.page.scope !== 'account' && orgId) {
    crumbs.push({ label: org?.name ?? 'Organization', to: `/o/${orgId}/projects` });
    if (projectId) crumbs.push({ label: project?.name ?? 'Project', to: projectPath(orgId, projectId) });
  }
  if (match && match.page.id !== 'overview') {
    crumbs.push({
      label: match.page.label,
      to: match.detail ? (pageHref(match.page, orgId, projectId) ?? undefined) : undefined,
    });
    if (match.detail) crumbs.push({ label: 'Details' });
  } else if (!match && location.pathname !== '/') {
    crumbs.push({ label: 'Page not found' });
  }
  return (
    <nav aria-label="Breadcrumb" className="min-w-0">
      <ol className="flex min-w-0 items-center gap-1 text-sm">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={`${c.label}-${i}`} className={`flex min-w-0 items-center gap-1 ${last ? '' : 'hidden sm:flex'}`}>
              {i > 0 && <ChevronRight aria-hidden className="hidden h-3.5 w-3.5 shrink-0 text-muted sm:block" />}
              {c.to && !last ? (
                <Link to={c.to} className="truncate text-muted hover:text-fg hover:underline">
                  {c.label}
                </Link>
              ) : (
                <span aria-current={last ? 'page' : undefined} className="truncate font-semibold">
                  {c.label}
                </span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function VerifyBanner() {
  const me = useMe();
  const toast = useToast();
  const resend = useMutation({
    mutationFn: () => api('/auth/resend-verification', { method: 'POST', body: {} }),
    onSuccess: () => toast('Verification email sent'),
    onError: (e) => toast(errorMessage(e), 'bad'),
  });
  if (!me.data?.emailConfigured || me.data.user.emailVerified) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-warn/30 bg-warn/10 px-4 py-2 text-sm">
      <span>Verify your email address to create API keys and invite teammates. Check your inbox.</span>
      <Button size="sm" loading={resend.isPending} onClick={() => resend.mutate()}>
        Resend email
      </Button>
    </div>
  );
}

function initials(name: string) {
  return (
    name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]?.toUpperCase())
      .join('') || '?'
  );
}

export function AppShell() {
  const { orgId, projectId, role, me } = useScope();
  const live = useLiveUpdates(projectId || undefined);
  const attention = useAttention(projectId);
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [jumping, setJumping] = useState(false);
  const openJump = useCallback(() => setJumping(true), []);
  useJumpShortcut(openJump);
  useEffect(() => {
    if (orgId && projectId) rememberProject(orgId, projectId);
  }, [orgId, projectId]);

  const logout = useMutation({
    mutationFn: () => api('/auth/logout', { method: 'POST', body: {} }),
    onSettled: () => {
      qc.clear();
      void navigate('/login');
    },
  });

  const fallbackOrg = orgId || lastProject()?.orgId;
  const projectPages = PAGES.filter((p) => p.scope === 'project');
  const orgPages = PAGES.filter((p) => p.scope === 'org' && (!p.adminOnly || !orgId || can(role, 'ADMIN')));

  return (
    <div className="flex min-h-full flex-col">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-panel focus:p-2"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-30 border-b border-line bg-panel">
        <nav aria-label="Main">
          <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2.5 sm:px-6">
            <Link to="/" className="flex shrink-0 items-center">
              <Logo size={24} />
            </Link>
            <Switchers />
            <div className="ml-auto flex shrink-0 items-center gap-2">
              <span className="hidden md:block md:w-56">
                <JumpButton onOpen={openJump} />
              </span>
              <span className="md:hidden">
                <JumpButton onOpen={openJump} compact />
              </span>
              <Link
                to="/getting-started"
                title="Getting started guide"
                className="rounded-lg p-1.5 text-muted hover:bg-panel-2 hover:text-fg"
              >
                <BookOpen aria-hidden className="h-4 w-4" />
                <span className="sr-only">Getting started guide</span>
              </Link>
              {projectId && <LiveBadge state={live} />}
              {projectId && <NotificationBell />}
              <ThemeSwitch />
              {fallbackOrg && <OrgMenu key={location.pathname} orgId={fallbackOrg} pages={orgPages} />}
              <Link
                to="/account"
                title={`Your account: ${me?.user.name ?? ''} (${me?.user.email ?? ''})`}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand hover:ring-2 hover:ring-brand/30"
              >
                <span aria-hidden>{initials(me?.user.name ?? '')}</span>
                <span className="sr-only">Account: {me?.user.email}</span>
              </Link>
              <button
                type="button"
                onClick={() => logout.mutate()}
                title="Sign out"
                className="rounded-lg p-1.5 text-muted transition-colors hover:bg-panel-2 hover:text-fg"
              >
                <LogOut aria-hidden className="h-4 w-4" />
                <span className="sr-only">Sign out</span>
              </button>
            </div>
          </div>
          {(orgId && projectId) || fallbackOrg ? (
            <div className="mx-auto flex max-w-7xl items-stretch overflow-x-auto px-2 [scrollbar-width:none] sm:px-4">
              {orgId && projectId
                ? projectPages.map((p) => (
                    <TabLink
                      key={p.id}
                      page={p}
                      to={projectPath(orgId, projectId, p.path)}
                      badge={p.id === 'jobs' ? attention : undefined}
                    />
                  ))
                : orgPages.map((p) => <TabLink key={p.id} page={p} to={`/o/${fallbackOrg}${p.path}`} />)}
            </div>
          ) : null}
        </nav>
      </header>
      <VerifyBanner />
      <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 py-6 sm:px-6 sm:py-8">
        <div className="mb-5">
          <Breadcrumbs />
        </div>
        <Outlet />
      </main>
      <CommandPalette open={jumping} onClose={() => setJumping(false)} />
    </div>
  );
}
