import { Router, type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import type { ZodType } from 'zod';
import type { ApiKey, Organization, Prisma, Project } from '@deadletter/db';
import {
  DomainError,
  ForbiddenError,
  UnauthenticatedError,
  abandonIdempotentRequest,
  authenticateApiKey,
  beginIdempotentRequest,
  canonicalJson,
  completeIdempotentRequest,
  sha256Hex,
} from '@deadletter/core';
import type { ApiKeyScope } from '@deadletter/shared';
import type { AppDeps } from '../http/context';
import type { RateLimiter, RateLimitRule } from '../http/rate-limit';

/**
 * The public API (`/v1`), authenticated with project API keys instead of session cookies. Every route is declared
 * here with its scope and its request/response schemas; the same list drives the router, the OpenAPI document
 * (./openapi.ts) and the tests, so documentation cannot drift from behaviour.
 */
export interface V1RouteDef {
  method: 'get' | 'post';
  /** Express path relative to /v1, e.g. `/jobs/:externalId`. */
  path: string;
  /** Permission the key needs; null = any valid key. */
  scope: ApiKeyScope | null;
  /** Event reporting: runs behind the load-shedding gate (503 + Retry-After when the server is saturated). */
  ingest?: boolean;
  summary: string;
  description?: string;
  tag: string;
  body?: ZodType;
  /** Path parameters and their descriptions, for the OpenAPI document. */
  params?: Record<string, string>;
  response: ZodType;
  /** HTTP status of a successful response. */
  status?: number;
  /** Accept an `Idempotency-Key` header: a retried request returns the stored response instead of running again. */
  idempotent?: boolean;
  /** Error codes this route documents beyond the common ones. */
  errors?: Record<number, string>;
  handler: (req: Request, ctx: V1Context, deps: AppDeps) => Promise<unknown>;
}

export interface V1Context {
  key: ApiKey;
  project: Project;
  org: Pick<Organization, 'id' | 'plan'>;
  /** `apikey:<prefix>`: recorded as the actor of everything this request writes. */
  actor: string;
}

export const v1Route = (def: V1RouteDef) => def;

const MIN = 60_000;
/** Generous for machines: the SDK batches, so a busy app sends about one request per second per process. */
export const V1_RULES = {
  ip: { name: 'v1-ip', limit: 1_200, windowMs: MIN },
  key: { name: 'v1-key', limit: 600, windowMs: MIN },
  project: { name: 'v1-project', limit: 1_200, windowMs: MIN },
} satisfies Record<string, RateLimitRule>;

const IDEMPOTENCY_KEY = /^[\x21-\x7e]{1,255}$/;

/** `Authorization: Bearer dl_live_…` (preferred) or `X-API-Key: dl_live_…`. Cookies are never accepted here. */
export function readApiKey(req: Request): string | undefined {
  const auth = req.get('authorization');
  if (auth) {
    const m = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    return m?.[1];
  }
  return req.get('x-api-key')?.trim() || undefined;
}

declare module 'express-serve-static-core' {
  interface Request {
    v1?: V1Context;
  }
}

/** Apply a limit. Only the per-key rule sets the RateLimit-* headers: that is the budget a client can act on. */
async function enforce(
  limiter: RateLimiter,
  res: Response,
  rule: RateLimitRule,
  subject: string,
  opts: { report: boolean; message: string },
) {
  const r = await limiter.hit(rule, subject);
  if (opts.report) {
    res.setHeader('ratelimit-limit', String(rule.limit));
    res.setHeader('ratelimit-remaining', String(r.remaining));
  }
  if (r.allowed) return;
  res.setHeader('retry-after', String(Math.max(1, Math.ceil(r.retryAfterMs / 1000))));
  throw new DomainError('RATE_LIMITED', 429, opts.message);
}

export function buildV1Router(
  routes: V1RouteDef[],
  deps: AppDeps,
  limiter: RateLimiter,
  ingestGate?: RequestHandler,
): Router {
  const router = Router();

  // Per-IP limit before authentication, so invalid keys cannot be tried at unlimited speed.
  router.use(async (req, res, next) => {
    const r = await limiter.hit(V1_RULES.ip, req.ip ?? 'unknown');
    if (r.allowed) return next();
    res.setHeader('retry-after', String(Math.max(1, Math.ceil(r.retryAfterMs / 1000))));
    next(new DomainError('RATE_LIMITED', 429, 'Too many requests from this address'));
  });

  const authenticate: RequestHandler = async (req, res, next) => {
    const raw = readApiKey(req);
    if (!raw) {
      res.setHeader('www-authenticate', 'Bearer');
      throw new UnauthenticatedError('Send your API key as "Authorization: Bearer dl_live_…"');
    }
    const { key, project, org } = await authenticateApiKey(deps.db, raw);
    req.v1 = { key, project, org, actor: `apikey:${key.prefix}` };
    await enforce(limiter, res, V1_RULES.key, key.id, {
      report: true,
      message: 'Too many requests for this API key. Slow down and retry later.',
    });
    await enforce(limiter, res, V1_RULES.project, project.id, {
      report: false,
      message: 'Too many requests for this project across all its keys. Slow down and retry later.',
    });
    next();
  };

  for (const def of routes) {
    const chain: RequestHandler[] = [authenticate];
    if (def.scope) {
      const scope = def.scope;
      chain.push((req, _res, next) =>
        next(
          req.v1!.key.scopes.includes(scope)
            ? undefined
            : new ForbiddenError(`This API key does not have the "${scope}" permission`),
        ),
      );
    }
    // After authentication, so requests with bad keys cannot take the slots.
    if (def.ingest && ingestGate) chain.push(ingestGate);
    chain.push(async (req: Request, res: Response, next: NextFunction) => {
      const ctx = req.v1!;
      const status = def.status ?? 200;
      const idemKey = def.idempotent ? req.get('idempotency-key') : undefined;
      if (idemKey === undefined) {
        res.status(status).json({ data: await def.handler(req, ctx, deps) });
        return;
      }
      if (!IDEMPOTENCY_KEY.test(idemKey)) {
        return next(new DomainError('VALIDATION_ERROR', 400, 'Idempotency-Key must be 1-255 printable characters'));
      }
      const begun = await beginIdempotentRequest(deps.db, {
        projectId: ctx.project.id,
        key: idemKey,
        requestHash: sha256Hex(`${req.method} ${req.baseUrl}${req.path}\n${canonicalJson(req.body ?? null)}`),
      });
      if (begun.kind === 'replay') {
        res.setHeader('idempotent-replayed', 'true');
        res.status(begun.statusCode).json(begun.response);
        return;
      }
      try {
        const body = { data: await def.handler(req, ctx, deps) } as Prisma.InputJsonObject;
        await completeIdempotentRequest(deps.db, begun.recordId, status, body);
        res.status(status).json(body);
      } catch (err) {
        // Release the key so the client can retry for real; a failed request has no stored answer.
        await abandonIdempotentRequest(deps.db, begun.recordId);
        throw err;
      }
    });
    router[def.method](def.path, ...chain);
  }
  return router;
}
