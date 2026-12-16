import { createErrorReporter, type ErrorReporter } from '@deadletter/shared/error-report';
import { fetchClientConfig } from './client-config';

/**
 * Browser error reporting to Sentry. The DSN comes from /api/client-config (empty unless the server sets
 * SENTRY_DSN or SENTRY_BROWSER_DSN), so the same build works with and without error tracking. Only the error and the
 * route pattern are sent: never page contents, query strings or form values.
 */
let reporter: ErrorReporter | undefined;
const early: unknown[] = [];

/** The page's path with ids replaced, e.g. /o/:id/p/:id/jobs/:id. */
function routePattern(): string {
  return location.pathname.replace(/\/[A-Za-z0-9_-]{16,}(?=\/|$)/g, '/:id');
}

export function reportError(err: unknown): void {
  if (reporter) reporter.capture(err, { route: routePattern() });
  else if (early.length < 10) early.push(err);
}

export async function initErrorTracking(): Promise<void> {
  addEventListener('error', (e) => reportError(e.error ?? e.message));
  addEventListener('unhandledrejection', (e) => reportError(e.reason));
  try {
    const cfg = await fetchClientConfig();
    if (!cfg.sentryDsn) return;
    reporter = createErrorReporter({
      dsn: cfg.sentryDsn,
      platform: 'javascript',
      service: 'web',
      ...(cfg.release ? { release: cfg.release } : {}),
      ...(cfg.environment ? { environment: cfg.environment } : {}),
    });
    for (const err of early.splice(0)) reportError(err);
  } catch {
    // Error tracking is optional; never let it break the app.
  } finally {
    if (!reporter) early.length = 0;
  }
}
