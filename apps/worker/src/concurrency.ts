import type { ConcurrencyLimiter } from '@deadletter/core';
import type { Redis } from '@deadletter/runtime';

/**
 * Per-queue execution slots in Redis, shared by every worker. A slot is a member of a sorted set scored by its expiry,
 * so slots held by a crashed worker free themselves instead of blocking the queue forever.
 */
const ACQUIRE = `
redis.call('ZREMRANGEBYSCORE', KEYS[1], '-inf', ARGV[1])
if redis.call('ZSCORE', KEYS[1], ARGV[3]) then return 1 end
if redis.call('ZCARD', KEYS[1]) >= tonumber(ARGV[2]) then return 0 end
redis.call('ZADD', KEYS[1], ARGV[4], ARGV[3])
redis.call('PEXPIRE', KEYS[1], ARGV[5])
return 1`;

const key = (queueId: string) => `dl:conc:${queueId}`;

export function redisConcurrencyLimiter(redis: Redis): ConcurrencyLimiter {
  return {
    async acquire(queueId, limit, holder, ttlMs) {
      const now = Date.now();
      const r = await redis.eval(ACQUIRE, 1, key(queueId), now, limit, holder, now + ttlMs, ttlMs * 2);
      return r === 1;
    },
    async release(queueId, holder) {
      await redis.zrem(key(queueId), holder);
    },
  };
}
