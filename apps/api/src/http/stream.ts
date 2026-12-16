import type { Response } from 'express';
import { changeChannel } from '@deadletter/core';
import type { Logger, Redis } from '@deadletter/runtime';

/** Keep-alive comment interval: below common proxy idle timeouts (Cloudflare closes idle streams after ~100 s). */
const HEARTBEAT_MS = 25_000;

/**
 * Fans change notices from Redis out to Server-Sent Events clients. One subscriber connection per API process, one
 * Redis channel per project with at least one open dashboard; unsubscribed when the last viewer leaves.
 */
export class ChangeHub {
  private subscriber: Redis | null = null;
  private readonly clients = new Map<string, Set<Response>>();
  private heartbeat: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  private sub(): Redis {
    if (this.subscriber) return this.subscriber;
    // The API connection fails fast (no offline queue); a subscriber must instead queue SUBSCRIBE until it is connected.
    const s = this.redis.duplicate({ enableOfflineQueue: true, maxRetriesPerRequest: null });
    s.on('error', (err: Error) => this.logger.warn({ err: err.message }, 'change hub: redis error'));
    s.on('message', (channel: string, message: string) => {
      const projectId = channel.slice(changeChannel('').length);
      for (const res of this.clients.get(projectId) ?? []) res.write(`event: change\ndata: ${message}\n\n`);
    });
    this.heartbeat = setInterval(() => {
      for (const set of this.clients.values()) for (const res of set) res.write(': ping\n\n');
    }, HEARTBEAT_MS);
    this.heartbeat.unref();
    this.subscriber = s;
    return s;
  }

  /** Start streaming to `res` until the client goes away. */
  open(projectId: string, res: Response) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      // no-transform keeps the compression middleware (and proxies) from buffering the stream
      'cache-control': 'no-cache, no-transform',
      connection: 'keep-alive',
      'x-accel-buffering': 'no',
    });
    res.write('retry: 5000\n\n');
    res.write('event: ready\ndata: {}\n\n');
    let set = this.clients.get(projectId);
    if (!set) {
      set = new Set();
      this.clients.set(projectId, set);
      this.sub()
        .subscribe(changeChannel(projectId))
        .catch((err: Error) => this.logger.warn({ err: err.message }, 'change hub: subscribe failed'));
    }
    set.add(res);
    res.on('close', () => {
      set.delete(res);
      if (set.size === 0) {
        this.clients.delete(projectId);
        this.subscriber?.unsubscribe(changeChannel(projectId)).catch(() => undefined);
      }
    });
  }

  close() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const set of this.clients.values()) for (const res of set) res.end();
    this.clients.clear();
    if (this.subscriber) {
      this.subscriber.disconnect();
      this.subscriber = null;
    }
  }
}
