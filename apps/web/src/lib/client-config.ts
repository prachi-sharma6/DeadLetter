import { useQuery } from '@tanstack/react-query';

/** Public server settings (GET /api/client-config). Nothing secret: a Sentry DSN is public by design. */
export interface ClientConfig {
  sentryDsn: string | null;
  statusPageUrl: string | null;
  /** True when the server has a Google OAuth client, so "Continue with Google" can be offered. */
  googleSignIn?: boolean;
  /** Contact address for the privacy policy and terms, if the operator set one. */
  supportEmail?: string | null;
  environment?: string;
  release?: string;
}

const EMPTY: ClientConfig = { sentryDsn: null, statusPageUrl: null };
let pending: Promise<ClientConfig> | undefined;

/** Fetched once per page load; falls back to "nothing configured" if the request fails. */
export function fetchClientConfig(): Promise<ClientConfig> {
  pending ??= fetch('/api/client-config')
    .then((res) => (res.ok ? (res.json() as Promise<ClientConfig>) : EMPTY))
    .catch(() => EMPTY);
  return pending;
}

export function useClientConfig() {
  return useQuery({ queryKey: ['client-config'], queryFn: fetchClientConfig, staleTime: Infinity });
}
