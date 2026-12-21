import type { ReactNode } from 'react';
import {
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
  RefreshCcw,
  Settings,
  SlidersHorizontal,
  User,
  Users,
} from 'lucide-react';
import { projectPath } from './session';

/**
 * Every signed-in page, described once. The sidebar, the breadcrumbs, the "Jump to" search and each page's header and
 * help panel all read from this list, so names, icons and explanations stay the same everywhere.
 */
export type PageScope = 'project' | 'org' | 'account';

export interface PageInfo {
  id: string;
  label: string;
  icon: ReactNode;
  scope: PageScope;
  /** Path below the project (`/jobs`) or organization (`/members`); empty for the project overview. */
  path: string;
  group: string;
  /** One sentence: what this page is for. Shown under the title, in search and as the link's tooltip. */
  summary: string;
  /** "How this page works": a few short, plain lines. */
  help: string[];
  /** Pages people usually go to next. */
  next?: string[];
  /** Search words besides the label. */
  keywords?: string;
  /** Hidden from people below this role. */
  adminOnly?: boolean;
}

const icon = (Icon: typeof ListChecks) => <Icon aria-hidden className="h-4 w-4" />;

export const PAGES: PageInfo[] = [
  {
    id: 'overview',
    label: 'Overview',
    icon: icon(LayoutDashboard),
    scope: 'project',
    path: '',
    group: 'Monitor',
    summary: "This project's health at a glance: what failed, what is new and what to do next.",
    help: [
      'The numbers cover every job your app has reported to this project.',
      'The red number counts jobs that failed for good or ran out of retries. Click it to review them.',
      'Everything on this page refreshes by itself while jobs change.',
    ],
    next: ['jobs', 'errors', 'alerts'],
    keywords: 'home dashboard summary health',
  },
  {
    id: 'jobs',
    label: 'Jobs',
    icon: icon(ListChecks),
    scope: 'project',
    path: '/jobs',
    group: 'Monitor',
    summary: 'Every job your app reported, newest first. Filter, open one, or retry many at once.',
    help: [
      'Use "Failed" to see only jobs that need you, or filter by status and queue.',
      'Open a job to see each attempt, its error, payload and timeline.',
      'Tick several jobs to retry or cancel them together.',
    ],
    next: ['errors', 'policies'],
    keywords: 'list search filter failed dead letter retry cancel',
  },
  {
    id: 'errors',
    label: 'Errors',
    icon: icon(AlertTriangle),
    scope: 'project',
    path: '/errors',
    group: 'Monitor',
    summary: 'Failures grouped by cause, so one bug shows up once instead of hundreds of times.',
    help: [
      'Jobs that failed with the same error type, message and stack are grouped together.',
      '"New" and "rising" tags show errors that just started or are getting worse.',
      'After you ship a fix, retry every failed job of a group in one click.',
    ],
    next: ['jobs', 'alerts'],
    keywords: 'error groups exceptions causes stack trace bugs',
  },
  {
    id: 'analytics',
    label: 'Analytics',
    icon: icon(BarChart3),
    scope: 'project',
    path: '/analytics',
    group: 'Monitor',
    summary: 'Throughput, success rate, retries and durations over time, per queue and job type.',
    help: [
      'Pick a time range at the top; times are shown in your time zone.',
      'The success rate counts only jobs that finished (succeeded or failed for good).',
      'Export CSV downloads the same numbers for a spreadsheet.',
    ],
    next: ['errors', 'queues'],
    keywords: 'charts metrics graphs stats trends csv export',
  },
  {
    id: 'alerts',
    label: 'Alerts',
    icon: icon(BellRing),
    scope: 'project',
    path: '/alerts',
    group: 'Respond',
    summary: 'Get told when jobs fail, pile up or stop being picked up: in the app, by email or in Slack.',
    help: [
      'A rule says what to watch (for example "a job fails") and who to tell.',
      'Cooldowns stop the same alert from repeating while you fix things.',
      'Use "Send test" to check a rule reaches you before you rely on it.',
    ],
    next: ['errors', 'policies'],
    keywords: 'notifications rules email slack notify',
  },
  {
    id: 'policies',
    label: 'Retry policies',
    icon: icon(RefreshCcw),
    scope: 'project',
    path: '/policies',
    group: 'Respond',
    summary: 'How many times DeadLetter retries a job it runs, and how long it waits between tries.',
    help: [
      'Policies apply to retries, replays and jobs submitted to DeadLetter, not to retries your own queue makes.',
      'The first policy that matches a job wins; without one, the default policy applies.',
      'The preview shows the waiting times before you save.',
    ],
    next: ['jobs', 'queues'],
    keywords: 'backoff attempts delay retry rules',
  },
  {
    id: 'queues',
    label: 'Queues',
    icon: icon(FolderKanban),
    scope: 'project',
    path: '/queues',
    group: 'Run',
    summary: 'Each queue your jobs run on, with live counts. Pause one or limit how much runs at once.',
    help: [
      'A queue appears automatically the first time a job on it is reported.',
      "Pausing stops DeadLetter from starting retries and replays there; your own app's jobs keep running.",
      'Concurrency limits how many DeadLetter-run jobs of a queue run at the same time.',
    ],
    next: ['workers', 'policies'],
    keywords: 'pause resume concurrency throughput',
  },
  {
    id: 'workers',
    label: 'Workers & agents',
    icon: icon(Cpu),
    scope: 'project',
    path: '/workers',
    group: 'Run',
    summary: 'Who runs retries and replays for this project, and whether they are online.',
    help: [
      'Agents run inside your own app (pull mode) and need no open port.',
      'An agent shows here once it has checked in during the last minute.',
      'If none is online, retries wait until one connects.',
    ],
    next: ['docs', 'settings'],
    keywords: 'agent online sdk worker process pull push',
  },
  {
    id: 'docs',
    label: 'Setup & SDK',
    icon: icon(BookOpen),
    scope: 'project',
    path: '/docs',
    group: 'Connect',
    summary: 'Copy-paste code to connect your app: install the SDK, report jobs, run retries.',
    help: [
      'Start with step 1: install the SDK and give it an API key.',
      'BullMQ needs one line; any other runner uses track().',
      'Step 3 lets DeadLetter run retries inside your app.',
    ],
    next: ['keys', 'workers'],
    keywords: 'install sdk npm code guide connect instrument bullmq',
  },
  {
    id: 'keys',
    label: 'API keys',
    icon: icon(KeyRound),
    scope: 'project',
    path: '/keys',
    group: 'Connect',
    summary: 'Keys your app uses to report jobs. Each key is shown once; rotate or revoke it here.',
    help: [
      'Store the key as DEADLETTER_API_KEY in your app; never in browser code.',
      'Permissions limit what a key can do; the defaults suit the SDK.',
      'Rotate a key to replace it without downtime, or revoke it if it leaked.',
    ],
    next: ['docs'],
    keywords: 'token secret credentials rotate revoke',
  },
  {
    id: 'settings',
    label: 'Project settings',
    icon: icon(Settings),
    scope: 'project',
    path: '/settings',
    group: 'Connect',
    summary: 'Name, privacy of job data, and how DeadLetter runs retries (agent or webhook).',
    help: [
      'Extra fields to redact are hidden before job data is stored.',
      'Pull mode (agent) is recommended; push mode calls a signed webhook in your app.',
      'Deleting a project removes all of its jobs and keys.',
    ],
    next: ['workers', 'keys'],
    keywords: 'name redact webhook pull push delete project',
  },
  {
    id: 'projects',
    label: 'Projects',
    icon: icon(Building2),
    scope: 'org',
    path: '/projects',
    group: 'Organization',
    summary: 'Each project is one app or service whose background jobs you monitor.',
    help: [
      'Jobs, keys, alerts and settings belong to a project.',
      'Use one project per app or environment (for example "shop-production").',
    ],
    next: ['members'],
    keywords: 'apps services switch create',
  },
  {
    id: 'members',
    label: 'Members',
    icon: icon(Users),
    scope: 'org',
    path: '/members',
    group: 'Organization',
    summary: 'People in this organization and what each one is allowed to do.',
    help: [
      'Invite teammates by email; the invite link is valid for 7 days.',
      'Roles: viewers read, members also retry jobs, admins manage settings, owners can delete everything.',
    ],
    next: ['audit'],
    keywords: 'team invite roles people users',
  },
  {
    id: 'audit',
    label: 'Audit log',
    icon: icon(FileClock),
    scope: 'org',
    path: '/audit',
    group: 'Organization',
    summary: 'Security-relevant actions in this organization, newest first. Visible to admins.',
    help: [
      'Retries, key changes, invites and setting changes are recorded with who did them.',
      'Search by action, for example "job.retry" or "apikey".',
    ],
    keywords: 'history security log activity who',
    adminOnly: true,
  },
  {
    id: 'org-settings',
    label: 'Organization settings',
    icon: icon(SlidersHorizontal),
    scope: 'org',
    path: '/settings',
    group: 'Organization',
    summary: "This organization's name and, for owners, deleting it.",
    help: [
      'The name is shown to everyone in the organization.',
      'Only owners can delete the organization, with all of its projects and jobs.',
    ],
    keywords: 'organization plan limits name delete',
  },
  {
    id: 'account',
    label: 'Account',
    icon: icon(User),
    scope: 'account',
    path: '/account',
    group: 'You',
    summary: 'Your name, password, signed-in devices, data export and account deletion.',
    help: ['Changing your password signs out every other device.'],
    keywords: 'profile password sessions sign out delete',
  },
];

export const pageById = (id: string) => PAGES.find((p) => p.id === id);

export const PROJECT_GROUPS = ['Monitor', 'Respond', 'Run', 'Connect'] as const;

/** One-line description of each sidebar group. */
export const GROUP_HINT: Record<string, string> = {
  Monitor: 'See what happened',
  Respond: 'Get told and retry',
  Run: 'Where jobs run',
  Connect: 'Hook up your app',
  Organization: 'Your team',
};

/** Link to a page for the current organization and project (null if it needs a project that is not chosen). */
export function pageHref(page: PageInfo, orgId: string | undefined, projectId: string | undefined): string | null {
  if (page.scope === 'account') return page.path;
  if (!orgId) return null;
  if (page.scope === 'org') return `/o/${orgId}${page.path}`;
  return projectId ? projectPath(orgId, projectId, page.path) : null;
}

/** Which page a URL is, e.g. `/o/1/p/2/jobs/3` → Jobs (with `detail` set, as it is one job inside Jobs). */
export function pageForPath(pathname: string): { page: PageInfo; detail: boolean } | null {
  if (pathname === '/account') return { page: pageById('account')!, detail: false };
  const project = /^\/o\/[^/]+\/p\/[^/]+(\/[^/]+)?(\/.+)?$/.exec(pathname);
  if (project) {
    const page = PAGES.find((p) => p.scope === 'project' && p.path === (project[1] ?? ''));
    return page ? { page, detail: Boolean(project[2]) } : null;
  }
  const org = /^\/o\/[^/]+(\/[^/]+)$/.exec(pathname);
  if (org) {
    const page = PAGES.find((p) => p.scope === 'org' && p.path === org[1]);
    return page ? { page, detail: false } : null;
  }
  return null;
}
