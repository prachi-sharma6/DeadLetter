import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { BookOpen, CornerDownLeft, ExternalLink, FolderOpen, Search } from 'lucide-react';
import { PAGES, pageHref } from '../lib/pages';
import { can, useOrgProjects, useScope } from '../lib/session';

interface Item {
  id: string;
  label: string;
  hint: string;
  group: string;
  icon: ReactNode;
  href: string;
  external?: boolean;
  words: string;
}

/** Ctrl/⌘ K or "/" opens the jump-to search from anywhere in the dashboard. */
export function useJumpShortcut(open: () => void) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));
      if ((e.key === 'k' || e.key === 'K') && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        open();
      } else if (e.key === '/' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        open();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
}

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      aria-label="Jump to a page"
      onClose={onClose}
      onClick={(e) => e.target === ref.current && onClose()}
      className="mx-auto mt-[12vh] w-[calc(100%-2rem)] max-w-xl rounded-xl border border-line bg-panel p-0 text-fg shadow-2xl backdrop:bg-black/40"
    >
      {open && <Palette onDone={onClose} />}
    </dialog>
  );
}

function Palette({ onDone }: { onDone: () => void }) {
  const { orgId, projectId, project, role } = useScope();
  const projects = useOrgProjects(orgId || undefined);
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const listId = useId();
  const listRef = useRef<HTMLUListElement>(null);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const page of PAGES) {
      if (page.adminOnly && orgId && !can(role, 'ADMIN')) continue;
      const href = pageHref(page, orgId, projectId);
      if (!href) continue;
      out.push({
        id: page.id,
        label: page.label,
        hint: page.summary,
        group: page.scope === 'project' ? `${project?.name ?? 'This project'}` : page.group,
        icon: page.icon,
        href,
        words: `${page.label} ${page.keywords ?? ''} ${page.summary}`.toLowerCase(),
      });
    }
    for (const p of projects.data ?? []) {
      if (p.id === projectId) continue;
      out.push({
        id: `project-${p.id}`,
        label: p.name,
        hint: p.description || 'Open this project',
        group: 'Switch project',
        icon: <FolderOpen aria-hidden className="h-4 w-4" />,
        href: `/o/${orgId}/p/${p.id}`,
        words: `${p.name} project switch ${p.description ?? ''}`.toLowerCase(),
      });
    }
    out.push(
      {
        id: 'guide',
        label: 'Getting started guide',
        hint: 'Five minutes from sign-up to a recovered job',
        group: 'Help',
        icon: <BookOpen aria-hidden className="h-4 w-4" />,
        href: '/getting-started',
        words: 'getting started guide tutorial help how',
      },
      {
        id: 'api',
        label: 'API reference',
        hint: 'Every HTTP endpoint, with examples',
        group: 'Help',
        icon: <ExternalLink aria-hidden className="h-4 w-4" />,
        href: '/docs/api',
        external: true,
        words: 'api reference http endpoints openapi swagger help',
      },
    );
    return out;
  }, [orgId, projectId, project?.name, projects.data, role]);

  const shown = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    return terms.length ? items.filter((i) => terms.every((t) => i.words.includes(t))) : items;
  }, [items, query]);
  const current = Math.min(active, Math.max(0, shown.length - 1));

  useEffect(() => {
    listRef.current?.querySelector(`[data-index="${current}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [current]);

  const go = (item: Item | undefined) => {
    if (!item) return;
    onDone();
    if (item.external) window.location.assign(item.href);
    else void navigate(item.href);
  };

  let lastGroup = '';
  return (
    <div className="flex max-h-[70vh] flex-col">
      <div className="flex items-center gap-2 border-b border-line px-4">
        <Search aria-hidden className="h-4 w-4 shrink-0 text-muted" />
        <input
          autoFocus
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={shown.length ? `${listId}-${current}` : undefined}
          aria-label="Search pages and projects"
          placeholder="Where do you want to go? Try “failed”, “keys” or “alerts”"
          className="w-full bg-transparent py-3.5 text-[15px] outline-none placeholder:text-muted"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((current + 1) % Math.max(1, shown.length));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((current - 1 + shown.length) % Math.max(1, shown.length));
            } else if (e.key === 'Enter') {
              e.preventDefault();
              go(shown[current]);
            }
          }}
        />
        <kbd className="hidden rounded border border-line px-1.5 py-0.5 text-[11px] text-muted sm:inline">Esc</kbd>
      </div>
      <ul ref={listRef} id={listId} role="listbox" aria-label="Results" className="overflow-y-auto p-2">
        {shown.length === 0 && <li className="px-3 py-8 text-center text-sm text-muted">Nothing matches “{query}”.</li>}
        {shown.map((item, i) => {
          const header = item.group !== lastGroup ? item.group : null;
          lastGroup = item.group;
          return (
            <li key={item.id} role="presentation">
              {header && (
                <p aria-hidden className="px-3 pt-2 pb-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
                  {header}
                </p>
              )}
              <div
                id={`${listId}-${i}`}
                role="option"
                aria-selected={i === current}
                data-index={i}
                onMouseMove={() => setActive(i)}
                onClick={() => go(item)}
                className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 ${
                  i === current ? 'bg-brand-soft' : ''
                }`}
              >
                <span
                  className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    i === current ? 'bg-brand text-brand-fg' : 'bg-panel-2 text-muted'
                  }`}
                >
                  {item.icon}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-semibold">{item.label}</span>
                  <span className="block truncate text-xs text-muted">{item.hint}</span>
                </span>
                {i === current && <CornerDownLeft aria-hidden className="h-4 w-4 shrink-0 text-muted" />}
              </div>
            </li>
          );
        })}
      </ul>
      <div className="flex gap-4 border-t border-line px-4 py-2 text-[11px] text-muted">
        <span>↑ ↓ to move</span>
        <span>Enter to open</span>
        <span>Ctrl K or / to open this anywhere</span>
      </div>
    </div>
  );
}
