import { z, type ZodType } from 'zod';
import { errorResponseSchema } from '@deadletter/shared';
import type { V1RouteDef } from './registry';

type Json = Record<string, unknown>;

/**
 * OpenAPI 3.0 document for /v1, generated from the route registry and the shared Zod schemas. Schemas with a
 * `meta({ id })` become reusable components.
 */
export function buildOpenApi(routes: V1RouteDef[], opts: { serverUrl: string; version: string }): Json {
  const components: Record<string, unknown> = {};
  const toSchema = (schema: ZodType, io: 'input' | 'output'): Json => {
    // Zod puts schemas that have an id under `definitions` (OpenAPI target) or `$defs`; they become components.
    const {
      $defs,
      definitions,
      $schema: _ignored,
      ...rest
    } = z.toJSONSchema(schema, { target: 'openapi-3.0', io, unrepresentable: 'any' }) as Json & {
      $defs?: Record<string, unknown>;
      definitions?: Record<string, unknown>;
      $schema?: string;
    };
    // Request (input) and response (output) shapes of the same component can differ (defaults make fields optional
    // on input), so input variants get their own component name.
    const rename = (id: string) => (io === 'input' ? `${id}Input` : id);
    const relink = (v: unknown) =>
      JSON.parse(
        JSON.stringify(v).replace(
          /"#\/(?:\$defs|definitions)\/([^"]+)"/g,
          (_m, id: string) => `"#/components/schemas/${rename(id)}"`,
        ),
        // Drop noise: `format: date-time` already says it all, and ±2^53 bounds on every integer say nothing.
        function (this: Json, key, value: unknown) {
          if (key === 'pattern' && this.format === 'date-time') return undefined;
          if ((key === 'minimum' || key === 'maximum') && Math.abs(value as number) === Number.MAX_SAFE_INTEGER) {
            return undefined;
          }
          return value;
        },
      ) as Json;
    for (const [id, def] of Object.entries({ ...$defs, ...definitions })) components[rename(id)] = relink(def);
    return relink(rest);
  };
  const errorSchema = toSchema(errorResponseSchema, 'output');
  const errorResponse = (description: string) => ({
    description,
    content: { 'application/json': { schema: errorSchema } },
  });

  const paths: Record<string, Record<string, unknown>> = {};
  for (const r of routes) {
    const path = r.path.replace(/:(\w+)/g, '{$1}');
    const parameters: unknown[] = Object.entries(r.params ?? {}).map(([name, description]) => ({
      name,
      in: 'path',
      required: true,
      description,
      schema: { type: 'string' },
    }));
    if (r.idempotent) {
      parameters.push({
        name: 'Idempotency-Key',
        in: 'header',
        required: false,
        description:
          'Optional. Retrying a request with the same key returns the stored response instead of running it again ' +
          '(kept 24 hours). Reusing a key with a different body is rejected with 422.',
        schema: { type: 'string', maxLength: 255 },
      });
    }
    const responses: Record<string, unknown> = {
      [String(r.status ?? 200)]: {
        description: 'Success',
        content: { 'application/json': { schema: toSchema(r.response, 'output') } },
      },
      400: errorResponse('Invalid request (VALIDATION_ERROR)'),
      401: errorResponse('Missing, invalid, revoked or expired API key (UNAUTHENTICATED)'),
      403: errorResponse('The key lacks the required permission (FORBIDDEN)'),
      429: errorResponse('Rate limit (RATE_LIMITED); see the Retry-After header'),
    };
    for (const [status, codes] of Object.entries(r.errors ?? {})) responses[status] = errorResponse(codes);
    paths[path] ??= {};
    paths[path][r.method] = {
      tags: [r.tag],
      summary: r.summary,
      ...(r.description ? { description: r.description } : {}),
      ...(r.scope ? { 'x-required-permission': r.scope } : {}),
      operationId: `${r.method}${r.path.replace(/[^A-Za-z]+(\w)?/g, (_m, c?: string) => (c ? c.toUpperCase() : ''))}`,
      ...(parameters.length ? { parameters } : {}),
      ...(r.body
        ? {
            requestBody: {
              required: true,
              content: { 'application/json': { schema: toSchema(r.body, 'input') } },
            },
          }
        : {}),
      responses,
    };
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'DeadLetter API',
      version: opts.version,
      description:
        'Report background job events from your app and read job status. Authenticate with a project API key: ' +
        '`Authorization: Bearer dl_live_…`. Errors always have the shape `{ "error": { code, message, requestId } }`. ' +
        'The official SDK (`@deadletter/sdk`) batches, retries and de-duplicates for you.',
    },
    servers: [{ url: `${opts.serverUrl}/v1` }],
    security: [{ apiKey: [] }],
    tags: [
      { name: 'Events', description: 'Report what happens to your jobs.' },
      { name: 'Jobs', description: 'Read jobs back.' },
      { name: 'Recovery', description: 'Retry, cancel and replay jobs by your own id.' },
      { name: 'Agent', description: 'Pull mode: your SDK agent leases work and reports back.' },
      { name: 'Project', description: 'Check your setup.' },
    ],
    paths,
    components: {
      securitySchemes: { apiKey: { type: 'http', scheme: 'bearer', description: 'A project API key (dl_live_…)' } },
      schemas: components,
    },
  };
}
