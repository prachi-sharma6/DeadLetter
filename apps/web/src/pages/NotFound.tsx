import { useEffect } from 'react';
import { Link, isRouteErrorResponse, useRouteError } from 'react-router';
import { reportError } from '../lib/error-tracking';

export default function NotFound() {
  return (
    <div className="flex flex-col items-center gap-3 py-20 text-center">
      <p className="text-sm font-medium text-muted">404</p>
      <h1 className="text-xl font-semibold">Page not found</h1>
      <p className="max-w-sm text-sm text-muted">
        The page does not exist, or it belongs to an organization you are not a member of.
      </p>
      <Link to="/" className="link text-sm">
        Go to your projects
      </Link>
    </div>
  );
}

/** Shown when a page crashes or its code fails to load (e.g. after a deploy replaced the old files). */
export function RouteError() {
  const error = useRouteError();
  // Report crashes, not "page not found" responses.
  useEffect(() => {
    if (!isRouteErrorResponse(error)) reportError(error);
  }, [error]);
  const message = isRouteErrorResponse(error)
    ? `${error.status} ${error.statusText}`
    : error instanceof Error
      ? error.message
      : 'Unknown error';
  return (
    <main className="flex min-h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-xl font-semibold">Something went wrong</h1>
      <p className="max-w-md text-sm text-muted">{message}</p>
      <button type="button" className="link text-sm" onClick={() => location.reload()}>
        Reload the page
      </button>
    </main>
  );
}
