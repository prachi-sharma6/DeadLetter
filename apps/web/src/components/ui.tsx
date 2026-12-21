import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react';
import { Link, useLocation, useParams } from 'react-router';
import { ArrowRight, Check, Copy, HelpCircle, Inbox, Loader2, X } from 'lucide-react';
import { STATUS_LABEL, STATUS_TONE } from '../lib/format';
import { pageById, pageForPath, pageHref, type PageInfo } from '../lib/pages';
import type { JobStatus } from '../lib/types';

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(' ');

// ───────────────────────────── buttons ─────────────────────────────

type Variant = 'primary' | 'secondary' | 'danger' | 'ghost';
const VARIANT: Record<Variant, string> = {
  primary: 'bg-brand text-brand-fg hover:bg-brand-hover border border-transparent shadow-sm',
  secondary: 'bg-panel text-fg border border-line hover:border-muted/50 hover:bg-panel-2',
  danger: 'bg-bad text-white hover:opacity-90 border border-transparent',
  ghost: 'text-fg hover:bg-panel-2 border border-transparent',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  loading = false,
  className,
  children,
  disabled,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: Variant; size?: 'sm' | 'md'; loading?: boolean }) {
  return (
    <button
      type="button"
      {...rest}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cx(
        'inline-flex items-center justify-center gap-1.5 rounded-lg font-semibold whitespace-nowrap transition-colors disabled:cursor-not-allowed disabled:opacity-50',
        size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-4 py-2 text-sm',
        VARIANT[variant],
        className,
      )}
    >
      {loading && <Loader2 aria-hidden className="h-4 w-4 animate-spin" />}
      {children}
    </button>
  );
}

// ───────────────────────────── forms ─────────────────────────────

/** A labelled form control with hint and error text wired up for screen readers. */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode;
}) {
  const id = useId();
  const described = [hint && `${id}-hint`, error && `${id}-error`].filter(Boolean).join(' ') || undefined;
  return (
    <div>
      <label htmlFor={id} className="label">
        {label}
      </label>
      {children({ id, 'aria-describedby': described, 'aria-invalid': error ? true : undefined })}
      {hint && (
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="mt-1 text-xs text-bad">
          {error}
        </p>
      )}
    </div>
  );
}

export function FormError({ message }: { message?: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md border border-bad/30 bg-bad/10 px-3 py-2 text-sm text-bad">
      {message}
    </p>
  );
}

// ───────────────────────────── display ─────────────────────────────

export function StatusBadge({ status }: { status: JobStatus }) {
  return (
    <span className={cx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', STATUS_TONE[status])}>
      {STATUS_LABEL[status]}
    </span>
  );
}

export function Badge({
  children,
  tone = 'muted',
}: {
  children: ReactNode;
  tone?: 'muted' | 'ok' | 'bad' | 'warn' | 'info';
}) {
  const tones = {
    muted: 'text-muted bg-panel-2',
    ok: 'text-ok bg-ok/10',
    bad: 'text-bad bg-bad/10',
    warn: 'text-warn bg-warn/10',
    info: 'text-info bg-info/10',
  };
  return (
    <span className={cx('inline-flex rounded-full px-2 py-0.5 text-xs font-medium', tones[tone])}>{children}</span>
  );
}

/**
 * Top of every page: icon, group, title, what the page is for, and an optional "How this page works" panel with
 * links to the pages people usually visit next. Icon, group and help come from the page list (lib/pages).
 */
export function PageHeader({
  title,
  description,
  actions,
  eyebrow,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** Small line above the title; defaults to the page's group. */
  eyebrow?: ReactNode;
}) {
  const location = useLocation();
  const { orgId, projectId } = useParams();
  const match = pageForPath(location.pathname);
  const info = match?.page;
  const [helpOpen, setHelpOpen] = useState(false);
  const helpId = useId();
  const next = (info?.next ?? [])
    .map((id) => pageById(id))
    .map((p) => (p ? { page: p, href: pageHref(p, orgId, projectId) } : null))
    .filter((x): x is { page: PageInfo; href: string } => Boolean(x?.href));
  const showHelp = Boolean(info && !match?.detail && info.help.length);
  return (
    <div className="mb-7">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3.5">
          {info && !match?.detail && (
            <span
              aria-hidden
              className="mt-0.5 hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand sm:flex [&>svg]:h-5 [&>svg]:w-5"
            >
              {info.icon}
            </span>
          )}
          <div className="min-w-0">
            {(eyebrow ?? (info && !match?.detail)) && (
              <p className="text-xs font-semibold tracking-wide text-brand uppercase">
                {eyebrow ?? (info!.id === 'overview' ? 'Project overview' : info!.group)}
              </p>
            )}
            <h1 className="text-2xl font-bold tracking-tight break-words sm:text-[1.7rem]">{title}</h1>
            {(description ?? (match?.detail ? null : info?.summary)) && (
              <p className="mt-1 max-w-3xl text-sm leading-relaxed text-muted">{description ?? info?.summary}</p>
            )}
            {showHelp && (
              <button
                type="button"
                aria-expanded={helpOpen}
                aria-controls={helpId}
                onClick={() => setHelpOpen((v) => !v)}
                className="mt-2 inline-flex items-center gap-1.5 rounded-md text-xs font-semibold text-brand hover:underline"
              >
                <HelpCircle aria-hidden className="h-3.5 w-3.5" />
                {helpOpen ? 'Hide help' : 'How this page works'}
              </button>
            )}
          </div>
        </div>
        {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
      </div>
      {showHelp && helpOpen && (
        <div
          id={helpId}
          className="dl-enter mt-4 grid gap-4 rounded-xl border border-brand/25 bg-brand-soft/60 p-4 sm:grid-cols-[1fr_auto]"
        >
          <ul className="flex flex-col gap-1.5 text-sm">
            {info!.help.map((line) => (
              <li key={line} className="flex gap-2">
                <Check aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-brand" />
                <span>{line}</span>
              </li>
            ))}
          </ul>
          {next.length > 0 && (
            <div className="flex flex-col gap-1.5 sm:min-w-48">
              <p className="text-xs font-semibold text-muted">Often next</p>
              {next.map(({ page, href }) => (
                <Link
                  key={page.id}
                  to={href}
                  className="inline-flex items-center gap-2 text-sm font-medium text-brand hover:underline"
                >
                  <span aria-hidden className="[&>svg]:h-3.5 [&>svg]:w-3.5">
                    {page.icon}
                  </span>
                  {page.label}
                  <ArrowRight aria-hidden className="h-3.5 w-3.5" />
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function Section({
  title,
  description,
  actions,
  children,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="card p-4 sm:p-5">
      <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
        <div>
          <h2 className="font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Loading({ label = 'Loading…' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 py-12 text-sm text-muted">
      <Loader2 aria-hidden className="h-4 w-4 animate-spin" />
      {label}
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div role="alert" className="card flex flex-col items-center gap-3 p-8 text-center">
      <p className="font-medium">Could not load this page</p>
      <p className="text-sm text-muted">{error instanceof Error ? error.message : 'Unknown error'}</p>
      {onRetry && <Button onClick={onRetry}>Try again</Button>}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
  icon,
}: {
  title: string;
  description?: ReactNode;
  action?: ReactNode;
  icon?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center gap-2 px-4 py-10 text-center">
      <span
        aria-hidden
        className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-panel-2 text-muted [&>svg]:h-5 [&>svg]:w-5"
      >
        {icon ?? <Inbox />}
      </span>
      <p className="font-semibold">{title}</p>
      {description && <p className="max-w-md text-sm text-muted">{description}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export function CopyButton({ text, label = 'Copy' }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-label={copied ? 'Copied' : label}
      onClick={() => {
        void navigator.clipboard.writeText(text).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1_500);
        });
      }}
    >
      {copied ? <Check aria-hidden className="h-3.5 w-3.5" /> : <Copy aria-hidden className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : label}
    </Button>
  );
}

export function CodeBlock({ code, label }: { code: string; label?: string }) {
  return (
    <div className="overflow-hidden rounded-md border border-line bg-panel-2">
      <div className="flex justify-end border-b border-line px-1 py-0.5">
        <CopyButton text={code} label={label ? `Copy ${label}` : 'Copy'} />
      </div>
      <pre tabIndex={0} className="overflow-x-auto p-3 font-mono text-xs leading-relaxed">
        <code>{code}</code>
      </pre>
    </div>
  );
}

// ───────────────────────────── dialog ─────────────────────────────

/** Modal dialog on the native <dialog> element: focus is trapped and Escape closes it, as browsers implement. */
export function Dialog({
  open,
  onClose,
  title,
  children,
  footer,
  wide,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClose={onClose}
      className={cx(
        'm-auto w-[calc(100%-2rem)] rounded-lg border border-line bg-panel p-0 text-fg shadow-xl backdrop:bg-black/50',
        wide ? 'max-w-2xl' : 'max-w-md',
      )}
    >
      {open && (
        <div className="flex max-h-[85vh] flex-col">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <h2 id={titleId} className="font-semibold">
              {title}
            </h2>
            <Button variant="ghost" size="sm" aria-label="Close" onClick={onClose}>
              <X aria-hidden className="h-4 w-4" />
            </Button>
          </div>
          <div className="overflow-y-auto px-5 py-4">{children}</div>
          {footer && <div className="flex justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
        </div>
      )}
    </dialog>
  );
}

// ───────────────────────────── toasts ─────────────────────────────

interface Toast {
  id: number;
  message: string;
  tone: 'ok' | 'bad';
}
const ToastContext = createContext<(message: string, tone?: 'ok' | 'bad') => void>(() => undefined);
export const useToast = () => useContext(ToastContext);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((message: string, tone: 'ok' | 'bad' = 'ok') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-3), { id, message, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5_000);
  }, []);
  return (
    <ToastContext.Provider value={push}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed right-4 bottom-4 z-50 flex w-80 max-w-[calc(100%-2rem)] flex-col gap-2"
      >
        {toasts.map((t) => (
          <div
            key={t.id}
            role={t.tone === 'bad' ? 'alert' : 'status'}
            className={cx(
              'pointer-events-auto rounded-md border px-3 py-2 text-sm shadow-lg',
              t.tone === 'bad' ? 'border-bad/30 bg-panel text-bad' : 'border-line bg-panel text-fg',
            )}
          >
            {t.message}
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function Table({ children, label }: { children: ReactNode; label: string }) {
  return (
    <div className="overflow-x-auto" tabIndex={0} role="region" aria-label={`${label} (scrolls sideways)`}>
      <table aria-label={label} className="w-full border-collapse">
        {children}
      </table>
    </div>
  );
}
