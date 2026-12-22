import { Link } from 'react-router';
import { useClientConfig } from '../lib/client-config';

/** Why Google sign-in sent the user back (the `?google=` value set by the API). */
const REASONS: Record<string, string> = {
  cancelled: 'Google sign-in was cancelled.',
  state_mismatch: 'That sign-in attempt expired. Please try again.',
  exchange_failed: 'Could not finish signing in with Google. Please try again.',
  invalid_token: 'Google sign-in could not be checked. Please try again.',
  email_unverified: 'Your Google account email is not verified yet. Verify it with Google, or use email and password.',
  account_mismatch:
    'This email is already linked to a different Google account. Sign in with that Google account, or with your password.',
  unavailable: 'Google sign-in is not available right now. Use email and password.',
};

export const googleErrorMessage = (reason: string | null) =>
  reason ? (REASONS[reason] ?? 'Google sign-in failed. Please try again.') : null;

/** Google's "G" mark, in its official colours. */
export function GoogleMark() {
  return (
    <svg aria-hidden viewBox="0 0 48 48" className="h-[18px] w-[18px]">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

/**
 * "Continue with Google", shown only when the server has a Google OAuth client configured. It is a plain link: the
 * API redirects to Google and, after sign-in, back to `next`.
 */
export function GoogleSignIn({ next }: { next?: string | null }) {
  const config = useClientConfig();
  if (!config.data?.googleSignIn) return null;
  const href = `/api/auth/google/start${next ? `?next=${encodeURIComponent(next)}` : ''}`;
  return (
    <div className="flex flex-col gap-4">
      <a
        href={href}
        className="flex items-center justify-center gap-3 rounded-lg border border-line bg-panel px-4 py-2.5 text-sm font-semibold text-fg transition-colors hover:bg-panel-2"
      >
        <GoogleMark />
        Continue with Google
      </a>
      <div className="flex items-center gap-3 text-xs text-muted">
        <span aria-hidden className="h-px flex-1 bg-line" />
        or use your email
        <span aria-hidden className="h-px flex-1 bg-line" />
      </div>
    </div>
  );
}

/** Small print under the sign-in and sign-up forms. */
export function LegalNote() {
  return (
    <p className="text-center text-xs text-muted">
      By continuing you agree to the{' '}
      <Link className="link" to="/terms">
        Terms of Service
      </Link>{' '}
      and the{' '}
      <Link className="link" to="/privacy">
        Privacy Policy
      </Link>
      .
    </p>
  );
}
