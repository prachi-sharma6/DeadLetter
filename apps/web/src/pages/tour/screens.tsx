import type { ReactNode } from 'react';
import {
  AlertTriangle,
  Ban,
  Bell,
  BellRing,
  BookOpen,
  Check,
  ChevronDown,
  ChevronRight,
  Circle,
  Copy,
  ExternalLink,
  Eye,
  HelpCircle,
  KeyRound,
  ListChecks,
  Loader2,
  LogOut,
  Monitor,
  Moon,
  Plus,
  RotateCcw,
  Search,
  Send,
  Sun,
  TimerOff,
  Trash2,
  X,
} from 'lucide-react';
import { passwordChecklist } from '@deadletter/shared/password';
import { LogoMark } from '../../components/Logo';
import { GoogleMark } from '../../components/GoogleButton';

/**
 * Look-alike copies of the real DeadLetter screens for the landing page tour. They use the same classes, labels and
 * layout as the real pages (AppShell, PageHeader, Section, Dialog, ...), but are plain markup driven by `TourState`,
 * so the tour can type into them and click them. Nothing here is interactive for a visitor: the stage is inert.
 */

export type TourState = {
  focus?: string;
  pressed?: string;
  scrollY?: number;
  toast?: string;
  // 1. sign up
  name?: string;
  email?: string;
  pw?: string;
  pw2?: string;
  creating?: boolean;
  // 2. API key
  keyDialog?: 'new' | 'reveal';
  keyName?: string;
  keyCopied?: boolean;
  keyRow?: boolean;
  // 3. connect
  installCopied?: boolean;
  codeChars?: number;
  // 4. jobs
  jobRows?: number;
  failedView?: boolean;
  // 5. errors
  stackOpen?: boolean;
  // 6. alerts
  ruleDialog?: boolean;
  ruleEmail?: boolean;
  ruleSaved?: boolean;
  bellOpen?: boolean;
  alertFired?: boolean;
  // 7. retry
  retry?: 'dead' | 'retrying' | 'done';
};

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ───────────────────────────── building blocks (same classes as components/ui.tsx) ─────────────────────────────

type Variant = 'primary' | 'secondary' | 'ghost';
const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand text-brand-fg border border-transparent shadow-sm',
  secondary: 'bg-panel text-fg border border-line',
  ghost: 'text-fg border border-transparent',
};

function Btn({
  t,
  s,
  variant = 'secondary',
  size = 'md',
  loading,
  className,
  children,
}: {
  t?: string;
  s: TourState;
  variant?: Variant;
  size?: 'sm' | 'md';
  loading?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      data-t={t}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold whitespace-nowrap transition-transform duration-100',
        size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-4 py-2 text-sm',
        VARIANT[variant],
        t && s.pressed === t && 'scale-95 brightness-110',
        loading && 'opacity-70',
        className,
      )}
    >
      {loading && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
      {children}
    </span>
  );
}

/** A text box. Shows a blinking caret while the tour is typing into it. */
function Input({
  t,
  s,
  value,
  placeholder,
  secret,
  className,
}: {
  t: string;
  s: TourState;
  value?: string;
  placeholder?: string;
  secret?: boolean;
  className?: string;
}) {
  const focused = s.focus === t;
  const shown = secret ? '•'.repeat(value?.length ?? 0) : value;
  return (
    <span
      data-t={t}
      data-input
      className={cx(
        'input flex h-[38px] items-center',
        focused && 'border-brand ring-2 ring-brand/20',
        secret && 'pr-10',
        className,
      )}
    >
      {shown ? <span className={secret ? 'tracking-wider' : ''}>{shown}</span> : null}
      {focused && <span className="dl-caret ml-px inline-block h-4 w-px bg-fg" />}
      {!shown && !focused && placeholder && <span className="text-muted">{placeholder}</span>}
      {secret && (
        <span className="absolute right-0 flex w-10 justify-center text-muted">
          <Eye className="size-4" />
        </span>
      )}
    </span>
  );
}

function Label({ children }: { children: ReactNode }) {
  return <span className="label">{children}</span>;
}

function Badge({ tone = 'muted', children }: { tone?: 'muted' | 'ok' | 'bad' | 'warn'; children: ReactNode }) {
  const tones = {
    muted: 'text-muted bg-panel-2',
    ok: 'text-ok bg-ok/10',
    bad: 'text-bad bg-bad/10',
    warn: 'text-warn bg-warn/10',
  };
  return (
    <span className={cx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>
  );
}

type Status = 'COMPLETED' | 'DEAD_LETTER' | 'FAILED' | 'RETRYING' | 'PROCESSING';
const STATUS: Record<Status, [string, string]> = {
  COMPLETED: ['Completed', 'text-ok bg-ok/10'],
  DEAD_LETTER: ['Dead letter', 'text-bad bg-bad/15'],
  FAILED: ['Failed', 'text-bad bg-bad/10'],
  RETRYING: ['Retrying', 'text-warn bg-warn/10'],
  PROCESSING: ['Running', 'text-info bg-info/10'],
};
function StatusBadge({ status }: { status: Status }) {
  const [label, tone] = STATUS[status];
  return <span className={cx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', tone)}>{label}</span>;
}

function PageHeader({
  icon,
  group,
  title,
  description,
  actions,
}: {
  icon: ReactNode;
  group: string;
  title: string;
  description: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-7 flex items-start justify-between gap-4">
      <div className="flex min-w-0 items-start gap-3.5">
        <span className="mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand [&>svg]:h-5 [&>svg]:w-5">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-xs font-semibold tracking-wide text-brand uppercase">{group}</p>
          <p className="text-[1.7rem] font-bold tracking-tight">{title}</p>
          <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">{description}</p>
          <span className="mt-2 inline-flex items-center gap-1.5 text-xs font-semibold text-brand">
            <HelpCircle className="h-3.5 w-3.5" /> How this page works
          </span>
        </div>
      </div>
      {actions && <div className="flex gap-2">{actions}</div>}
    </div>
  );
}

function Section({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="card p-5">
      <div className="mb-4">
        <p className="font-semibold">{title}</p>
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
      </div>
      {children}
    </div>
  );
}

function Dialog({
  title,
  wide,
  children,
  footer,
}: {
  title: string;
  wide?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <div className="dl-tour-pop absolute inset-0 z-20 flex items-center justify-center bg-black/40">
      <div className={cx('w-full rounded-xl border border-line bg-panel shadow-xl', wide ? 'max-w-2xl' : 'max-w-lg')}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3">
          <p className="font-semibold">{title}</p>
          <X className="h-4 w-4 text-muted" />
        </div>
        <div className="px-5 py-4">{children}</div>
        {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </div>
    </div>
  );
}

function Toast({ message }: { message?: string }) {
  if (!message) return null;
  return (
    <div className="dl-tour-pop absolute right-4 bottom-4 z-30 w-80 rounded-md border border-line bg-panel px-3 py-2 text-sm text-fg shadow-lg">
      {message}
    </div>
  );
}

function CodeBlock({
  t,
  s,
  label,
  copied,
  children,
}: {
  t?: string;
  s: TourState;
  label: string;
  copied?: boolean;
  children: ReactNode;
}) {
  return (
    <div className="overflow-hidden rounded-md border border-line bg-panel-2">
      <div className="flex justify-end border-b border-line px-1 py-0.5">
        <span
          data-t={t}
          className={cx(
            'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-semibold text-fg transition-transform',
            t && s.pressed === t && 'scale-95',
          )}
        >
          {copied ? <Check className="h-3.5 w-3.5 text-ok" /> : <Copy className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : `Copy ${label}`}
        </span>
      </div>
      <pre className="min-h-[2.75rem] p-3 font-mono text-xs leading-relaxed whitespace-pre">{children}</pre>
    </div>
  );
}

// ───────────────────────────── app frame (same layout as components/AppShell.tsx) ─────────────────────────────

const TABS = [
  'Overview',
  'Jobs',
  'Errors',
  'Analytics',
  'Alerts',
  'Retry policies',
  'Queues',
  'Workers & agents',
  'Setup & SDK',
  'API keys',
  'Project settings',
];

function AppFrame({
  s,
  tab,
  crumbs,
  jobsBadge,
  children,
}: {
  s: TourState;
  tab: string;
  crumbs: string[];
  jobsBadge?: number;
  children: ReactNode;
}) {
  return (
    <div className="relative flex h-full flex-col bg-bg">
      <div className="border-b border-line bg-panel">
        <div className="flex items-center gap-x-4 px-6 py-2.5">
          <span className="inline-flex items-center gap-2.5 font-bold tracking-tight">
            <LogoMark size={24} />
            DeadLetter
          </span>
          <span className="flex items-center gap-2">
            <span className="input flex w-auto items-center gap-2 px-2 py-1 text-[13px] font-medium">
              Acme <ChevronDown className="h-3.5 w-3.5" />
            </span>
            <span className="text-muted">/</span>
            <span className="input flex w-auto items-center gap-6 px-2 py-1 text-[13px] font-medium">
              Checkout <ChevronDown className="h-3.5 w-3.5" />
            </span>
          </span>
          <div className="ml-auto flex items-center gap-2">
            <span className="flex w-56 items-center gap-2 rounded-lg border border-line bg-panel px-3 py-1.5 text-sm text-muted">
              <Search className="h-4 w-4" />
              <span className="flex-1">Jump to…</span>
              <kbd className="rounded border border-line bg-panel-2 px-1.5 text-[11px]">Ctrl K</kbd>
            </span>
            <span className="p-1.5 text-muted">
              <BookOpen className="h-4 w-4" />
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-panel px-2.5 py-1 text-xs text-muted">
              <span className="dl-pulse h-2 w-2 rounded-full bg-ok" /> Live
            </span>
            <span className="relative">
              <span data-t="bell" className="inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs">
                <Bell className="h-4 w-4" />
                {s.alertFired && (
                  <span className="dl-tour-pop rounded-full bg-bad px-1.5 text-xs font-semibold text-white">1</span>
                )}
              </span>
              {s.bellOpen && <AlertsPanel />}
            </span>
            <span className="flex overflow-hidden rounded-lg border border-line bg-panel">
              <span className="bg-panel-2 p-1.5 text-fg dark:bg-transparent dark:text-muted">
                <Sun className="h-4 w-4" />
              </span>
              <span className="p-1.5 text-muted dark:bg-panel-2 dark:text-fg">
                <Moon className="h-4 w-4" />
              </span>
              <span className="p-1.5 text-muted">
                <Monitor className="h-4 w-4" />
              </span>
            </span>
            <span className="flex items-center gap-1 px-2.5 py-1.5 text-sm font-medium text-muted">
              Organization <ChevronDown className="h-3.5 w-3.5" />
            </span>
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-brand-soft text-xs font-bold text-brand">
              AR
            </span>
            <span className="p-1.5 text-muted">
              <LogOut className="h-4 w-4" />
            </span>
          </div>
        </div>
        <div className="flex items-stretch px-4">
          {TABS.map((label) => (
            <span
              key={label}
              data-t={`tab-${label}`}
              className={cx(
                'flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-3 text-sm font-medium whitespace-nowrap',
                label === tab ? 'border-brand text-brand' : 'border-transparent text-muted',
              )}
            >
              {label}
              {label === 'Jobs' && jobsBadge ? (
                <span
                  data-t="jobs-badge"
                  className="rounded-full bg-bad px-1.5 py-px text-[11px] leading-4 font-semibold text-white"
                >
                  {jobsBadge}
                </span>
              ) : null}
            </span>
          ))}
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-hidden">
        <div className="dl-tour-scroll px-6 py-8" style={{ transform: `translateY(-${s.scrollY ?? 0}px)` }}>
          <div className="mb-5 flex items-center gap-1 text-sm">
            {crumbs.map((c, i) => (
              <span key={c} className="flex items-center gap-1">
                {i > 0 && <ChevronRight className="h-3.5 w-3.5 text-muted" />}
                <span className={i === crumbs.length - 1 ? 'font-semibold' : 'text-muted'}>{c}</span>
              </span>
            ))}
          </div>
          {children}
        </div>
      </div>
      <Toast message={s.toast} />
    </div>
  );
}

function AlertsPanel() {
  return (
    <div className="dl-tour-pop absolute right-0 z-30 mt-2 w-96 rounded-lg border border-line bg-panel text-left shadow-lg">
      <div className="flex items-center justify-between border-b border-line px-4 py-2">
        <p className="text-sm font-medium">Alerts</p>
        <span className="px-2.5 py-1 text-xs font-semibold">Mark all read</span>
      </div>
      <div className="px-4 py-2.5">
        <span className="block text-sm font-medium">send-receipt ran out of retries</span>
        <span className="block truncate text-xs text-muted">
          Job receipt-2045 (emails) ran out of retries after 3 attempt(s). SmtpError: Connection to smtp.mailer…
        </span>
        <span className="block text-xs text-muted">just now</span>
      </div>
      <span className="block border-t border-line px-4 py-2 text-center text-sm link">
        Alert rules and delivery log
      </span>
    </div>
  );
}

// ───────────────────────────── 1. sign up (pages/auth/Signup.tsx) ─────────────────────────────

export function SignupScreen({ s }: { s: TourState }) {
  const pw = s.pw ?? '';
  const pw2 = s.pw2 ?? '';
  return (
    <div className="relative h-full overflow-hidden bg-bg">
      <div
        className="dl-tour-scroll flex justify-center p-4 pt-8"
        style={{ transform: `translateY(-${s.scrollY ?? 0}px)` }}
      >
        <div className="w-full max-w-sm">
          <div className="mb-8 flex justify-center text-lg">
            <span className="inline-flex items-center gap-2.5 font-bold tracking-tight">
              <LogoMark />
              DeadLetter
            </span>
          </div>
          <div className="card p-7">
            <p className="text-xl font-bold tracking-tight">Create your account</p>
            <p className="mt-1 text-sm text-muted">
              Free plan: 3 projects, 5 teammates and 5,000 jobs per project per day.
            </p>
            <div className="mt-5 flex flex-col gap-4">
              <span className="flex items-center justify-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5 text-sm font-semibold">
                <GoogleMark /> Continue with Google
              </span>
              <span className="flex items-center gap-3 text-xs text-muted">
                <span className="h-px flex-1 bg-line" />
                or use your email
                <span className="h-px flex-1 bg-line" />
              </span>
            </div>
            <div className="mt-4 flex flex-col gap-4">
              <div>
                <Label>Name</Label>
                <Input t="name" s={s} value={s.name} />
              </div>
              <div>
                <Label>Email</Label>
                <Input t="email" s={s} value={s.email} />
              </div>
              <div>
                <Label>Password</Label>
                <span className="relative block">
                  <Input t="pw" s={s} value={pw} secret />
                </span>
                <ul className="mt-1 grid grid-cols-2 gap-x-4 gap-y-0.5 text-xs text-muted">
                  {passwordChecklist(pw).map((c) => (
                    <li key={c.id} className={cx('flex items-center gap-1.5', c.met && 'text-ok')}>
                      {c.met ? <Check className="size-3.5" /> : <Circle className="size-3" />}
                      {c.label}
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <Label>Retype password</Label>
                <span className="relative block">
                  <Input t="pw2" s={s} value={pw2} secret />
                </span>
                <p className="mt-1 h-4 text-xs">
                  {pw2 && pw2 === pw && (
                    <span className="flex items-center gap-1.5 text-ok">
                      <Check className="size-3.5" /> Passwords match
                    </span>
                  )}
                </p>
              </div>
              <Btn t="create" s={s} variant="primary" loading={s.creating}>
                Create account
              </Btn>
              <p className="text-center text-xs text-muted">
                By continuing you agree to the <span className="link">Terms of Service</span> and the{' '}
                <span className="link">Privacy Policy</span>.
              </p>
            </div>
          </div>
          <p className="mt-4 text-center text-sm text-muted">
            Already have an account? <span className="link">Sign in</span>
          </p>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────────── 2. API key (pages/ApiKeys.tsx) ─────────────────────────────

const SCOPES = [
  ['jobs:write', 'Report jobs and events (SDK)'],
  ['jobs:read', 'Read jobs and stats'],
  ['recover', 'Retry, replay and cancel jobs, run the agent'],
] as const;

export function KeysScreen({ s }: { s: TourState }) {
  return (
    <AppFrame s={s} tab="API keys" crumbs={['Acme', 'Checkout', 'API keys']}>
      <PageHeader
        icon={<KeyRound />}
        group="Connect"
        title="API keys"
        description={
          <>
            Keys let your app report jobs to this project. Each key is shown once; store it as DEADLETTER_API_KEY.{' '}
            <span className="link">Setup guide</span>
          </>
        }
        actions={
          <Btn t="new-key" s={s} variant="primary">
            <Plus className="h-4 w-4" /> New key
          </Btn>
        }
      />
      <div className="card">
        {s.keyRow ? (
          <table className="w-full border-collapse">
            <thead>
              <tr>
                {['Name', 'Key', 'Permissions', 'Last used', 'Status', ''].map((h) => (
                  <th key={h} className="th">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr className="dl-tour-row">
                <td className="td font-medium">production workers</td>
                <td className="td font-mono text-xs">dl_live_3f9c2a1e…</td>
                <td className="td text-xs text-muted">jobs:write, jobs:read, recover</td>
                <td className="td text-muted">never</td>
                <td className="td">
                  <Badge tone="ok">active</Badge>
                </td>
                <td className="td text-right">
                  <Btn s={s} size="sm">
                    Rotate
                  </Btn>{' '}
                  <Btn s={s} size="sm" variant="ghost">
                    Revoke
                  </Btn>
                </td>
              </tr>
            </tbody>
          </table>
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
            <span className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-panel-2 text-muted">
              <KeyRound className="h-5 w-5" />
            </span>
            <p className="font-semibold">No API keys yet</p>
            <p className="max-w-md text-sm text-muted">Create one to connect your app.</p>
            <Btn s={s} variant="primary" className="mt-2">
              Create key
            </Btn>
          </div>
        )}
      </div>
      {s.keyDialog === 'new' && (
        <Dialog
          title="New API key"
          footer={
            <>
              <Btn s={s}>Cancel</Btn>
              <Btn t="create-key" s={s} variant="primary">
                Create key
              </Btn>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <div>
              <Label>Name</Label>
              <Input t="key-name" s={s} value={s.keyName} />
              <p className="mt-1 text-xs text-muted">Where it is used, e.g. “production workers”.</p>
            </div>
            <div>
              <p className="label">Permissions</p>
              <div className="flex flex-col gap-1.5">
                {SCOPES.map(([scope, label]) => (
                  <span key={scope} className="flex items-start gap-2 text-sm">
                    <span className="mt-0.5 flex h-4 w-4 items-center justify-center rounded-sm bg-brand text-brand-fg">
                      <Check className="h-3 w-3" />
                    </span>
                    <span>
                      <span className="font-mono text-xs">{scope}</span> <span className="text-muted">· {label}</span>
                    </span>
                  </span>
                ))}
              </div>
            </div>
          </div>
        </Dialog>
      )}
      {s.keyDialog === 'reveal' && (
        <Dialog
          title="Copy your API key now"
          footer={
            <Btn t="saved-it" s={s} variant="primary">
              I saved it
            </Btn>
          }
        >
          <p className="mb-3 text-sm">
            This is the only time the full key is shown. Store it in your secrets manager or environment.
          </p>
          <CodeBlock t="copy-key" s={s} label="API key" copied={s.keyCopied}>
            dl_live_3f9c2a1e••••••••••••••••••••••••
          </CodeBlock>
          <p className="mt-3 text-sm text-muted">Never put it in code that runs in a browser or a public repository.</p>
        </Dialog>
      )}
    </AppFrame>
  );
}

// ───────────────────────────── 3. connect (pages/Docs.tsx) ─────────────────────────────

export const WORKER_CODE = `import { Worker } from 'bullmq';
import { DeadLetter, instrumentBullMQ } from '@deadletter/sdk';

const dl = new DeadLetter(); // reads DEADLETTER_API_KEY
const worker = new Worker('emails', processEmail, { connection });
instrumentBullMQ(dl, worker);`;

export function ConnectScreen({ s }: { s: TourState }) {
  const typed = WORKER_CODE.slice(0, s.codeChars ?? 0);
  const typing = (s.codeChars ?? 0) > 0 && (s.codeChars ?? 0) < WORKER_CODE.length;
  return (
    <AppFrame s={s} tab="Setup & SDK" crumbs={['Acme', 'Checkout', 'Setup & SDK']}>
      <PageHeader
        icon={<BookOpen />}
        group="Connect"
        title="Setup & SDK"
        description="Connect your app in a few minutes. The SDK batches and retries in the background and never logs your key or job data."
        actions={
          <span className="link inline-flex items-center gap-1 text-sm">
            API reference <ExternalLink className="h-3.5 w-3.5" />
          </span>
        }
      />
      <div className="flex flex-col gap-5">
        <Section title="1. Install and configure">
          <CodeBlock t="copy-install" s={s} label="install command" copied={s.installCopied}>
            npm install @deadletter/sdk
          </CodeBlock>
        </Section>
        <Section title="2. Report your jobs" description="BullMQ is one line; anything else uses track().">
          <p className="mb-2 text-sm font-semibold">BullMQ</p>
          <CodeBlock s={s} label="BullMQ example">
            {typed}
            {typing && <span className="dl-caret ml-px inline-block h-3.5 w-px translate-y-0.5 bg-fg" />}
          </CodeBlock>
        </Section>
      </div>
    </AppFrame>
  );
}

// ───────────────────────────── 4. jobs (pages/Jobs.tsx) ─────────────────────────────

type Row = { name: string; id: string; status: Status; queue: string; attempts: string; error?: string; ago: string };
const SMTP = 'SmtpError: Connection to smtp.mailer.example timed out after 3000 ms';
/** Newest first, as the real list orders them. They arrive one by one from the bottom up. */
const ROWS: Row[] = [
  {
    name: 'send-receipt',
    id: 'receipt-2045',
    status: 'DEAD_LETTER',
    queue: 'emails',
    attempts: '3/3',
    error: SMTP,
    ago: 'just now',
  },
  { name: 'sync-inventory', id: 'job-1041', status: 'COMPLETED', queue: 'sync', attempts: '1/3', ago: 'just now' },
  {
    name: 'send-receipt',
    id: 'receipt-2044',
    status: 'DEAD_LETTER',
    queue: 'emails',
    attempts: '3/3',
    error: SMTP,
    ago: '4 seconds ago',
  },
  {
    name: 'charge-card',
    id: 'charge-3107',
    status: 'FAILED',
    queue: 'payments',
    attempts: '1/3',
    error: 'CardDeclined: Card was declined (insufficient funds)',
    ago: '6 seconds ago',
  },
  {
    name: 'charge-card',
    id: 'job-1040',
    status: 'COMPLETED',
    queue: 'payments',
    attempts: '1/3',
    ago: '7 seconds ago',
  },
  {
    name: 'send-receipt',
    id: 'receipt-2041',
    status: 'DEAD_LETTER',
    queue: 'emails',
    attempts: '3/3',
    error: SMTP,
    ago: '9 seconds ago',
  },
  {
    name: 'sync-inventory',
    id: 'job-1039',
    status: 'COMPLETED',
    queue: 'sync',
    attempts: '1/3',
    ago: '11 seconds ago',
  },
  {
    name: 'send-receipt',
    id: 'job-1038',
    status: 'COMPLETED',
    queue: 'emails',
    attempts: '1/3',
    ago: '12 seconds ago',
  },
];
export const JOB_ROWS = ROWS.length;

export function JobsScreen({ s }: { s: TourState }) {
  const shown = ROWS.slice(ROWS.length - (s.jobRows ?? 0));
  const rows = s.failedView ? shown.filter((r) => r.status === 'DEAD_LETTER' || r.status === 'FAILED') : shown;
  const attention = shown.filter((r) => r.status === 'DEAD_LETTER' || r.status === 'FAILED').length;
  return (
    <AppFrame s={s} tab="Jobs" crumbs={['Acme', 'Checkout', 'Jobs']} jobsBadge={attention}>
      <PageHeader
        icon={<ListChecks />}
        group="Monitor"
        title={s.failedView ? 'Failed jobs' : 'Jobs'}
        description={
          s.failedView
            ? 'Jobs that failed for good or ran out of retries. Fix the cause, then retry them here.'
            : 'Every job reported to this project, newest first.'
        }
        actions={
          s.failedView && (
            <Btn s={s} variant="primary">
              <RotateCcw className="h-4 w-4" /> Retry all matching
            </Btn>
          )
        }
      />
      <div className="mb-4 flex gap-2">
        <span className="flex rounded-lg border border-line bg-panel-2 p-0.5 text-sm">
          <span className={cx('rounded-md px-3 py-1', !s.failedView && 'bg-panel font-medium shadow-sm')}>All</span>
          <span
            data-t="failed-filter"
            className={cx('rounded-md px-3 py-1', s.failedView && 'bg-panel font-medium shadow-sm')}
          >
            Failed
          </span>
        </span>
        {!s.failedView && (
          <span className="input flex w-auto items-center gap-6 py-1.5">
            Any status <ChevronDown className="h-3.5 w-3.5" />
          </span>
        )}
        <span className="input flex w-auto items-center gap-6 py-1.5">
          All queues <ChevronDown className="h-3.5 w-3.5" />
        </span>
        <span className="input flex flex-1 items-center py-1.5 text-muted">Search job id or name (starts with)</span>
      </div>
      <div className="card overflow-hidden">
        <table className="w-full table-fixed border-collapse">
          <thead>
            <tr>
              <th className="th w-10" />
              <th className="th w-44">Job</th>
              <th className="th w-28">Status</th>
              <th className="th w-24">Queue</th>
              <th className="th w-20">Attempts</th>
              <th className="th">Last error</th>
              <th className="th w-32">Created</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="dl-tour-row">
                <td className="td">
                  <span className="block h-4 w-4 rounded-sm border border-line" />
                </td>
                <td className="td">
                  <span className="link font-medium">{r.name}</span>
                  <span className="block truncate font-mono text-xs text-muted">{r.id}</span>
                </td>
                <td className="td">
                  <StatusBadge status={r.status} />
                </td>
                <td className="td">{r.queue}</td>
                <td className="td">{r.attempts}</td>
                <td className="td truncate text-xs">
                  {r.error ? (
                    <>
                      <span className="font-semibold">{r.error.split(':')[0]}:</span>
                      {r.error.slice(r.error.indexOf(':') + 1)}
                    </>
                  ) : (
                    <span className="text-muted">—</span>
                  )}
                </td>
                <td className="td text-muted">{r.ago}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </AppFrame>
  );
}

// ───────────────────────────── 5. errors (pages/Errors.tsx) ─────────────────────────────

const STACK = [
  'SmtpError: Connection to smtp.mailer.example timed out after 3000 ms',
  '    at Mailer.send (src/mailer.ts:42:11)',
  '    at sendReceipt (src/jobs/send-receipt.ts:18:5)',
  '    at Worker.process (node_modules/bullmq/dist/worker.js:418:20)',
];

function ErrorGroup({
  title,
  where,
  sample,
  count,
  jobs,
  rising,
  children,
}: {
  title: string;
  where: string;
  sample: string;
  count: number;
  jobs: number;
  rising?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="card p-5">
      <div className="flex items-start justify-between gap-6">
        <div className="min-w-0">
          <p data-t={rising ? 'error-group' : undefined} className="flex items-center gap-2 font-semibold">
            {title} <Badge>new</Badge>
            {rising && <Badge tone="bad">rising</Badge>}
          </p>
          <p className="mt-1 text-sm text-muted">{where} · first seen 2 minutes ago · last seen just now</p>
        </div>
        <div className="flex shrink-0 items-start gap-5 text-right">
          <div className="flex flex-col items-end">
            <span className="h-7 w-1 rounded-sm bg-bad" />
            <span className="mt-1 text-xs text-muted">{count} in the last 24 h · 0 the day before</span>
          </div>
          <div>
            <p className="font-semibold">
              {count} failure{count === 1 ? '' : 's'}
            </p>
            <p className="text-xs text-muted">
              in {jobs} job{jobs === 1 ? '' : 's'}
            </p>
          </div>
        </div>
      </div>
      <p className="mt-3 font-mono text-sm text-muted">{sample}</p>
      {children}
      <p className="mt-3 flex gap-4 text-sm">
        <span className="link">See jobs</span>
        <span className="link">Retry failed jobs with this error</span>
      </p>
    </div>
  );
}

export function ErrorsScreen({ s }: { s: TourState }) {
  return (
    <AppFrame s={s} tab="Errors" crumbs={['Acme', 'Checkout', 'Errors']} jobsBadge={4}>
      <PageHeader
        icon={<AlertTriangle />}
        group="Monitor"
        title="Errors"
        description="Failures grouped by cause, most recent first. Open a group to see and retry its jobs."
      />
      <div className="flex flex-col gap-4">
        <ErrorGroup
          title="SmtpError: Connection to smtp.mailer.example timed out after <n> ms"
          where="emails · send-receipt"
          sample="Connection to smtp.mailer.example timed out after 3000 ms"
          count={12}
          jobs={4}
          rising
        >
          <p data-t="stack-toggle" className="mt-2 inline-flex items-center gap-1 text-sm">
            <span className={cx('inline-block text-[10px] transition-transform', s.stackOpen && 'rotate-90')}>▶</span>{' '}
            Sample stack trace
          </p>
          {s.stackOpen && (
            <pre className="dl-tour-open mt-2 overflow-hidden rounded-md bg-panel-2 p-3 font-mono text-[13px] leading-relaxed">
              {STACK.map((line) => (
                <span
                  key={line}
                  data-t={line.includes('send-receipt.ts') ? 'stack-line' : undefined}
                  className={cx(
                    'block rounded px-1',
                    line.includes('send-receipt.ts') && 'dl-tour-mark bg-bad/15 font-semibold text-bad',
                  )}
                >
                  {line}
                </span>
              ))}
            </pre>
          )}
        </ErrorGroup>
        <ErrorGroup
          title="CardDeclined: Card was declined (insufficient funds)"
          where="payments · charge-card"
          sample="Card was declined (insufficient funds)"
          count={1}
          jobs={1}
        />
      </div>
    </AppFrame>
  );
}

// ───────────────────────────── 6. alerts (pages/Alerts.tsx) ─────────────────────────────

function Checkbox({ t, s, checked, label }: { t?: string; s: TourState; checked: boolean; label: string }) {
  return (
    <span data-t={t} className="flex items-center gap-2 text-sm">
      <span
        className={cx(
          'flex h-4 w-4 items-center justify-center rounded-sm border transition-colors',
          checked ? 'border-brand bg-brand text-brand-fg' : 'border-muted bg-panel',
          t && s.pressed === t && 'scale-90',
        )}
      >
        {checked && <Check className="h-3 w-3" />}
      </span>
      {label}
    </span>
  );
}

export function AlertsScreen({ s }: { s: TourState }) {
  return (
    <AppFrame s={s} tab="Alerts" crumbs={['Acme', 'Checkout', 'Alerts']} jobsBadge={4}>
      <PageHeader
        icon={<BellRing />}
        group="Respond"
        title="Alerts"
        description="Get told when jobs fail, pile up or stop being picked up: in the app, by email or in Slack."
        actions={
          <Btn t="new-rule" s={s} variant="primary">
            <Plus className="h-4 w-4" /> New rule
          </Btn>
        }
      />
      <Section title="Rules">
        {s.ruleSaved ? (
          <div className="dl-tour-row flex items-start justify-between gap-4 py-1">
            <div>
              <p className="flex items-center gap-2 font-medium">
                A job runs out of retries <Badge tone="warn">warning</Badge>
              </p>
              <p className="mt-0.5 text-sm text-muted">
                A job runs out of retries · In-app, Email · at most every 15 min
              </p>
              <p className="mt-0.5 text-xs text-muted">Last fired: {s.alertFired ? 'just now' : 'never'}</p>
            </div>
            <div className="flex items-center gap-2">
              <Btn s={s} size="sm">
                <Send className="h-3.5 w-3.5" /> Send test
              </Btn>
              <Btn s={s} size="sm" variant="ghost">
                Turn off
              </Btn>
              <Trash2 className="h-4 w-4 text-muted" />
            </div>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 py-8 text-center">
            <span className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-panel-2 text-muted">
              <BellRing className="h-5 w-5" />
            </span>
            <p className="font-semibold">No alert rules yet</p>
            <p className="max-w-md text-sm text-muted">
              A good start: “A job runs out of retries” in the app and by email.
            </p>
          </div>
        )}
      </Section>
      {s.ruleDialog && (
        <Dialog
          title="New alert rule"
          wide
          footer={
            <>
              <Btn s={s}>Cancel</Btn>
              <Btn t="create-rule" s={s} variant="primary">
                Create rule
              </Btn>
            </>
          }
        >
          <div className="flex flex-col gap-4">
            <div>
              <Label>Alert me when</Label>
              <span className="input flex items-center justify-between">
                A job runs out of retries <ChevronDown className="h-4 w-4" />
              </span>
              <p className="mt-1 text-xs text-muted">A job that ends DEAD_LETTER.</p>
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <Label>Name</Label>
                <span className="input block">A job runs out of retries</span>
              </div>
              <div>
                <Label>Severity</Label>
                <span className="input flex items-center justify-between">
                  Warning <ChevronDown className="h-4 w-4" />
                </span>
              </div>
              <div>
                <Label>Quiet period (minutes)</Label>
                <span className="input block">15</span>
                <p className="mt-1 text-xs text-muted">After firing, the rule stays quiet this long. 0 = every time.</p>
              </div>
              <div>
                <Label>Send to</Label>
                <div className="flex flex-col gap-2">
                  <Checkbox s={s} checked label="In-app" />
                  <Checkbox t="rule-email" s={s} checked={!!s.ruleEmail} label="Email" />
                  <Checkbox s={s} checked={false} label="Slack" />
                </div>
              </div>
            </div>
          </div>
        </Dialog>
      )}
    </AppFrame>
  );
}

// ───────────────────────────── 7. retry (pages/JobDetail.tsx) ─────────────────────────────

export function RetryScreen({ s }: { s: TourState }) {
  const state = s.retry ?? 'dead';
  const status: Status = state === 'dead' ? 'DEAD_LETTER' : state === 'retrying' ? 'RETRYING' : 'COMPLETED';
  const attempts: [string, Status, string, string, string][] = [
    ['1', 'FAILED', 'First run', '3.00 s', SMTP],
    ['2', 'FAILED', 'Automatic retry', '3.00 s', SMTP],
    ['3', 'FAILED', 'Automatic retry', '3.00 s', SMTP],
  ];
  if (state !== 'dead')
    attempts.push([
      '4',
      state === 'done' ? 'COMPLETED' : 'PROCESSING',
      'Manual retry',
      state === 'done' ? '412 ms' : '—',
      '—',
    ]);
  return (
    <AppFrame s={s} tab="Jobs" crumbs={['Acme', 'Checkout', 'Jobs', 'Details']} jobsBadge={state === 'done' ? 3 : 4}>
      <div className="card mb-5 flex items-start justify-between gap-4 p-6">
        <div>
          <p className="flex items-center gap-3 text-2xl font-bold tracking-tight">
            send-receipt <StatusBadge status={status} />
          </p>
          <p className="mt-2 flex items-center gap-4 text-sm text-muted">
            <span className="font-mono text-xs text-fg">receipt-2041</span>
            <span className="flex items-center gap-1 font-semibold text-fg">
              <Copy className="h-3.5 w-3.5" /> Copy id
            </span>
            <span>
              Queue <span className="link font-mono text-xs">emails</span>
            </span>
            <span>Attempt {state === 'dead' ? 3 : 4} of 3</span>
            <span>Created 2 minutes ago</span>
          </p>
        </div>
        <div className="flex gap-2">
          {state === 'dead' && (
            <>
              <Btn t="retry" s={s} variant="primary">
                <RotateCcw className="h-4 w-4" /> Retry
              </Btn>
              <Btn s={s}>
                <Copy className="h-4 w-4" /> Replay
              </Btn>
              <Btn s={s} variant="ghost">
                <Ban className="h-4 w-4" /> Cancel job
              </Btn>
            </>
          )}
          {state === 'retrying' && (
            <>
              <Btn s={s}>
                <TimerOff className="h-4 w-4" /> Cancel pending retry
              </Btn>
              <Btn s={s} variant="ghost">
                <Ban className="h-4 w-4" /> Cancel job
              </Btn>
            </>
          )}
          {state === 'done' && (
            <Btn s={s}>
              <Copy className="h-4 w-4" /> Replay
            </Btn>
          )}
        </div>
      </div>
      {state === 'retrying' && (
        <p className="dl-tour-pop mb-5 rounded-md border border-info/30 bg-info/10 px-3 py-2 text-sm">
          Attempt 4 is <span className="link">running in your agent</span>.
        </p>
      )}
      <Section title="Attempts" description="Select two attempts to compare them side by side.">
        <table className="w-full border-collapse">
          <thead>
            <tr>
              {['#', 'Result', 'Why it ran', 'Started', 'Duration', 'Error'].map((h) => (
                <th key={h} className="th">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {attempts.map(([n, result, why, duration, error]) => (
              <tr key={n} className={n === '4' ? 'dl-tour-row' : undefined}>
                <td className="td">{n}</td>
                <td className="td">
                  <StatusBadge status={result === 'COMPLETED' ? 'COMPLETED' : result} />
                </td>
                <td className="td">{why}</td>
                <td className="td text-muted">{n === '4' ? 'now' : '2 minutes ago'}</td>
                <td className="td">{duration}</td>
                <td className="td max-w-0 truncate text-xs">{error}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Section>
    </AppFrame>
  );
}
