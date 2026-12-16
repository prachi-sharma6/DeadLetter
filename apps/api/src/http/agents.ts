import type { Redis } from '@deadletter/runtime';

/** Pull agents seen polling recently, per project (a sorted set scored by last poll time). */
const key = (projectId: string) => `dl:agents:${projectId}`;
export const AGENT_SEEN_MS = 60_000;

export async function markAgentSeen(redis: Redis, projectId: string, agentId: string) {
  const now = Date.now();
  await redis
    .multi()
    .zadd(key(projectId), now, agentId)
    .zremrangebyscore(key(projectId), 0, now - AGENT_SEEN_MS)
    .pexpire(key(projectId), AGENT_SEEN_MS * 2)
    .exec();
}

export async function connectedAgents(redis: Redis, projectId: string): Promise<string[]> {
  try {
    return await redis.zrangebyscore(key(projectId), Date.now() - AGENT_SEEN_MS, '+inf');
  } catch {
    return []; // presence is informational; never fail a request over it
  }
}

/** Agents seen recently, with when each last polled. */
export async function agentsWithLastSeen(redis: Redis, projectId: string) {
  try {
    const flat = await redis.zrangebyscore(key(projectId), Date.now() - AGENT_SEEN_MS, '+inf', 'WITHSCORES');
    const out: { id: string; lastSeenAt: string }[] = [];
    for (let i = 0; i < flat.length; i += 2) {
      out.push({ id: flat[i]!, lastSeenAt: new Date(Number(flat[i + 1])).toISOString() });
    }
    return out;
  } catch {
    return [];
  }
}
