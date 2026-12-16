import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';

export type LiveState = 'connecting' | 'live' | 'offline';

/**
 * Live updates for one project over Server-Sent Events. Change notices only say which jobs changed, so the page
 * refetches what it shows (debounced to at most once a second). After a reconnect everything is refetched, because
 * notices sent while disconnected are gone.
 */
export function useLiveUpdates(projectId: string | undefined): LiveState {
  const qc = useQueryClient();
  const [state, setState] = useState<LiveState>('connecting');

  useEffect(() => {
    if (!projectId || typeof EventSource === 'undefined') return;
    const es = new EventSource(`/api/projects/${projectId}/stream`);
    let timer: ReturnType<typeof setTimeout> | null = null;
    let wasOffline = false;
    const refresh = () => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        void qc.invalidateQueries({ queryKey: ['project', projectId] });
      }, 1_000);
    };
    es.addEventListener('ready', () => {
      setState('live');
      if (wasOffline) refresh();
      wasOffline = false;
    });
    es.addEventListener('change', refresh);
    es.onerror = () => {
      setState('offline'); // EventSource reconnects by itself
      wasOffline = true;
    };
    return () => {
      es.close();
      if (timer) clearTimeout(timer);
    };
  }, [projectId, qc]);

  return state;
}
