import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router';
import { Bell } from 'lucide-react';
import { api } from '../lib/api';
import { timeAgo } from '../lib/format';
import { projectPath, useScope } from '../lib/session';
import type { Notifications as Data } from '../lib/types';
import { Badge, Button } from './ui';

/** Header bell: in-app alerts for the current project, shared by the whole team. */
export function NotificationBell() {
  const { orgId, projectId } = useScope();
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const data = useQuery({
    queryKey: ['project', projectId, 'notifications'],
    queryFn: () => api<Data>(`/projects/${projectId}/notifications`),
    refetchInterval: 60_000,
  });
  const markAll = useMutation({
    mutationFn: () => api(`/projects/${projectId}/notifications/read`, { method: 'POST', body: { all: true } }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['project', projectId, 'notifications'] }),
  });
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const unread = data.data?.unread ?? 0;
  return (
    <div ref={box} className="relative">
      <Button
        variant="ghost"
        size="sm"
        aria-expanded={open}
        aria-haspopup="true"
        aria-label={unread ? `Alerts, ${unread} unread` : 'Alerts'}
        onClick={() => setOpen((o) => !o)}
      >
        <Bell aria-hidden className="h-4 w-4" />
        {unread > 0 && (
          <span aria-hidden className="rounded-full bg-bad px-1.5 text-xs font-semibold text-white">
            {unread > 99 ? '99+' : unread}
          </span>
        )}
      </Button>
      {open && (
        <div
          role="region"
          aria-label="Recent alerts"
          className="absolute right-0 z-30 mt-2 w-96 max-w-[90vw] rounded-lg border border-line bg-panel shadow-lg"
        >
          <div className="flex items-center justify-between border-b border-line px-4 py-2">
            <p className="text-sm font-medium">Alerts</p>
            {unread > 0 && (
              <Button size="sm" variant="ghost" loading={markAll.isPending} onClick={() => markAll.mutate()}>
                Mark all read
              </Button>
            )}
          </div>
          <ul className="max-h-96 divide-y divide-line overflow-y-auto">
            {data.data?.items.length === 0 && (
              <li className="px-4 py-6 text-center text-sm text-muted">No alerts yet.</li>
            )}
            {data.data?.items.map((n) => (
              <li key={n.id} className={n.readAt ? 'opacity-70' : ''}>
                <Link
                  to={n.link ?? projectPath(orgId, projectId, '/alerts')}
                  onClick={() => setOpen(false)}
                  className="block px-4 py-2.5 hover:bg-panel-2"
                >
                  <span className="flex items-center gap-2 text-sm font-medium">
                    {!n.readAt && <span className="sr-only">Unread:</span>}
                    {n.title}
                    {n.severity === 'CRITICAL' && <Badge tone="bad">critical</Badge>}
                  </span>
                  <span className="block truncate text-xs text-muted">{n.body}</span>
                  <span className="block text-xs text-muted">{timeAgo(n.createdAt)}</span>
                </Link>
              </li>
            ))}
          </ul>
          <Link
            to={projectPath(orgId, projectId, '/alerts')}
            onClick={() => setOpen(false)}
            className="block border-t border-line px-4 py-2 text-center text-sm link"
          >
            Alert rules and delivery log
          </Link>
        </div>
      )}
    </div>
  );
}
