/**
 * Live updates for the dashboard. Write paths call `notifyJobChange` after their transaction commits; a publisher
 * (one per process) batches the notices per project and publishes them on Redis, where every API instance fans them
 * out to its Server-Sent Events clients. Notices are hints ("these jobs changed, refetch"), never data, so a lost one
 * only delays a refresh, and clients also refetch after reconnecting.
 */
type Listener = (projectId: string, jobId: string) => void;

const listeners = new Set<Listener>();

export function onJobChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyJobChange(projectId: string, jobId: string | undefined): void {
  if (!jobId) return;
  for (const l of listeners) {
    try {
      l(projectId, jobId);
    } catch {
      // a broken listener must never fail the write that triggered it
    }
  }
}

export const changeChannel = (projectId: string) => `dl:changes:${projectId}`;

export interface ChangeMessage {
  jobIds: string[];
  /** More jobs changed than are listed: refetch everything. */
  truncated?: boolean;
}

interface Publisher {
  publish(channel: string, message: string): Promise<unknown>;
}
let publisherStarted = false;
let target: Publisher | null = null;

/**
 * Publish batched change notices to Redis (at most one message per project every `intervalMs`). One publisher per
 * process: the API and an in-process worker share it. A later call only points it at the newer connection, so a
 * process that recreates its app (tests, restarts) never keeps publishing to a closed one.
 */
export function startChangePublisher(redis: Publisher, intervalMs = 300) {
  target = redis;
  if (publisherStarted) return () => undefined;
  publisherStarted = true;
  const pending = new Map<string, Set<string>>();
  const stop = onJobChange((projectId, jobId) => {
    const set = pending.get(projectId) ?? new Set<string>();
    set.add(jobId);
    pending.set(projectId, set);
  });
  const timer = setInterval(() => {
    for (const [projectId, ids] of pending) {
      const jobIds = [...ids].slice(0, 50);
      const msg: ChangeMessage = { jobIds, ...(ids.size > jobIds.length ? { truncated: true } : {}) };
      target?.publish(changeChannel(projectId), JSON.stringify(msg)).catch(() => undefined);
    }
    pending.clear();
  }, intervalMs);
  timer.unref();
  return () => {
    stop();
    clearInterval(timer);
    publisherStarted = false;
    target = null;
  };
}
