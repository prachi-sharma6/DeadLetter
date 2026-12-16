import { useEffect, useState, type ReactNode } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate, useParams } from 'react-router';
import {
  Activity,
  AlertTriangle,
  BarChart3,
  BellRing,
  BookOpen,
  Building2,
  Cpu,
  FileClock,
  FolderKanban,
  KeyRound,
  LayoutDashboard,
  ListChecks,
  LogOut,
  Menu,
  Monitor,
  Moon,
  RefreshCcw,
  Settings,
  Sun,
  User,
  Users,
  SlidersHorizontal,
  X,
} from 'lucide-react';
import { api, errorMessage } from '../lib/api';
import { useLiveUpdates, type LiveState } from '../lib/live';
import { can, lastProject, projectPath, rememberProject, useMe, useOrgProjects, useScope } from '../lib/session';
import { setTheme, useTheme, type ThemeChoice } from '../lib/theme';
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

function NavItem({ to, icon, children, end }: { to: string; icon: ReactNode; children: ReactNode; end?: boolean }) {
  return (
    <NavLink
      to={to}
      end={end}
      className={({ isActive }) =>
        `flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm ${
          isActive ? 'bg-brand/10 font-medium text-brand' : 'text-fg hover:bg-panel-2'
        }`
      }
    >
      <span aria-hidden className="shrink-0 [&>svg]:h-4 [&>svg]:w-4">
        {icon}
      </span>
      {children}
    </NavLink>
  );
}

function LiveBadge({ state }: { state: LiveState }) {
  const text = { connecting: 'Connecting', live: 'Live', offline: 'Reconnecting' }[state];
  const dot = { connecting: 'bg-muted', live: 'bg-ok', offline: 'bg-warn' }[state];
  return (
    <span
      className="inline-flex items-center gap-1.5 text-xs text-muted"
      title="Pages refresh by themselves when jobs change"
    >
      <span aria-hidden className={`h-2 w-2 rounded-full ${dot}`} />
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
    <div role="group" aria-label="Theme" className="flex rounded-md border border-line">
      {options.map(([value, icon, label]) => (
        <button
          key={value}
          type="button"
          aria-label={label}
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

function Switchers() {
  const { orgId, projectId } = useParams();
  const me = useMe();
  const projects = useOrgProjects(orgId);
  const navigate = useNavigate();
  return (
    <div className="flex flex-col gap-2">
      <label className="sr-only" htmlFor="org-switch">
        Organization
      </label>
      <select
        id="org-switch"
        className="input py-1.5"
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
          <label className="sr-only" htmlFor="project-switch">
            Project
          </label>
          <select
            id="project-switch"
            className="input py-1.5"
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

export function AppShell() {
  const { orgId, projectId, role } = useScope();
  const live = useLiveUpdates(projectId || undefined);
  const location = useLocation();
  const navigate = useNavigate();
  const qc = useQueryClient();
  // The mobile menu stays open only on the page where it was opened, so following a link closes it.
  const [openOn, setOpenOn] = useState<string | null>(null);
  const open = openOn === location.pathname;
  const setOpen = (v: boolean) => setOpenOn(v ? location.pathname : null);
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

  const p = (rest = '') => projectPath(orgId, projectId, rest);
  const fallbackOrg = orgId || lastProject()?.orgId;

  const nav = (
    <nav aria-label="Main" className="flex flex-1 flex-col gap-5 overflow-y-auto p-3">
      <Switchers />
      {orgId && projectId && (
        <div className="flex flex-col gap-0.5">
          <p className="px-2.5 pb-1 text-xs font-medium tracking-wide text-muted uppercase">Project</p>
          <NavItem to={p()} end icon={<LayoutDashboard />}>
            Overview
          </NavItem>
          <NavItem to={p('/jobs')} icon={<ListChecks />}>
            Jobs
          </NavItem>
          <NavItem to={p('/errors')} icon={<AlertTriangle />}>
            Errors
          </NavItem>
          <NavItem to={p('/analytics')} icon={<BarChart3 />}>
            Analytics
          </NavItem>
          <NavItem to={p('/alerts')} icon={<BellRing />}>
            Alerts
          </NavItem>
          <NavItem to={p('/queues')} icon={<FolderKanban />}>
            Queues
          </NavItem>
          <NavItem to={p('/workers')} icon={<Cpu />}>
            Workers &amp; agents
          </NavItem>
          <NavItem to={p('/policies')} icon={<RefreshCcw />}>
            Retry policies
          </NavItem>
          <NavItem to={p('/keys')} icon={<KeyRound />}>
            API keys
          </NavItem>
          <NavItem to={p('/docs')} icon={<BookOpen />}>
            Setup &amp; SDK
          </NavItem>
          <NavItem to={p('/settings')} icon={<Settings />}>
            Project settings
          </NavItem>
        </div>
      )}
      {fallbackOrg && (
        <div className="flex flex-col gap-0.5">
          <p className="px-2.5 pb-1 text-xs font-medium tracking-wide text-muted uppercase">Organization</p>
          <NavItem to={`/o/${fallbackOrg}/projects`} icon={<Building2 />}>
            Projects
          </NavItem>
          <NavItem to={`/o/${fallbackOrg}/members`} icon={<Users />}>
            Members
          </NavItem>
          {(!orgId || can(role, 'ADMIN')) && (
            <NavItem to={`/o/${fallbackOrg}/audit`} icon={<FileClock />}>
              Audit log
            </NavItem>
          )}
          <NavItem to={`/o/${fallbackOrg}/settings`} icon={<SlidersHorizontal />}>
            Organization settings
          </NavItem>
        </div>
      )}
      <div className="mt-auto flex flex-col gap-0.5 border-t border-line pt-3">
        <NavItem to="/account" icon={<User />}>
          Account
        </NavItem>
        <button
          type="button"
          onClick={() => logout.mutate()}
          className="flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-left text-sm text-fg hover:bg-panel-2"
        >
          <LogOut aria-hidden className="h-4 w-4" />
          Sign out
        </button>
      </div>
    </nav>
  );

  return (
    <div className="flex min-h-full">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded focus:bg-panel focus:p-2"
      >
        Skip to content
      </a>
      <aside className="hidden w-64 shrink-0 flex-col border-r border-line bg-panel lg:flex">
        <Link to="/" className="flex items-center gap-2 px-4 py-4 font-semibold">
          <Activity aria-hidden className="h-5 w-5 text-brand" /> DeadLetter
        </Link>
        {nav}
      </aside>
      {open && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <button
            type="button"
            aria-label="Close menu"
            className="absolute inset-0 bg-black/40"
            onClick={() => setOpen(false)}
          />
          <aside className="relative flex h-full w-72 max-w-[85%] flex-col bg-panel">
            <div className="flex items-center justify-between px-4 py-3">
              <span className="font-semibold">DeadLetter</span>
              <Button variant="ghost" size="sm" aria-label="Close menu" onClick={() => setOpen(false)}>
                <X aria-hidden className="h-4 w-4" />
              </Button>
            </div>
            {nav}
          </aside>
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-3 border-b border-line bg-panel px-4 py-2">
          <Button variant="ghost" size="sm" className="lg:hidden" aria-label="Open menu" onClick={() => setOpen(true)}>
            <Menu aria-hidden className="h-5 w-5" />
          </Button>
          <div className="ml-auto flex items-center gap-3">
            {projectId && <LiveBadge state={live} />}
            {projectId && <NotificationBell />}
            <ThemeSwitch />
          </div>
        </header>
        <VerifyBanner />
        <main id="main" className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-6">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
