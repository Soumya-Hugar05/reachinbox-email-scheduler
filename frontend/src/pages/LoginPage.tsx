import { Navigate, useSearchParams } from 'react-router-dom';
import { InlineError } from '../components/ui/States';
import { useConfig, useMe } from '../hooks/queries';
import { oauthUrls } from '../services/endpoints';

const ERRORS: Record<string, string> = {
  access_denied: 'Google sign-in was cancelled.',
  invalid_state: 'Your sign-in session expired. Please try again.',
  oauth_failed: 'Google sign-in failed. Please try again.',
  email_not_verified: 'Your Google account email address is not verified.',
  google_not_configured: 'Google sign-in is not configured on the server yet (GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET).',
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden>
      <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
      <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.9 1.2 8 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function LoginPage() {
  const [params] = useSearchParams();
  const { data: me, isLoading } = useMe();
  const { data: config } = useConfig();
  if (!isLoading && me) return <Navigate to="/scheduled" replace />;

  const error = params.get('error');
  const notConfigured = config && !config.googleConfigured;

  return (
    <div className="flex min-h-full items-center justify-center bg-canvas px-4 py-12">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center justify-center gap-2">
          <span className="flex size-8 items-center justify-center rounded-md bg-ink text-sm font-bold text-white">RI</span>
          <span className="text-lg font-semibold tracking-tight">ReachInbox</span>
        </div>
        <div className="rounded-lg border border-line bg-surface p-6">
          <h1 className="text-lg font-semibold">Sign in</h1>
          <p className="mt-1 text-sm text-ink-3">Schedule campaigns and track every send.</p>
          <div className="mt-5 space-y-3">
            {error && <InlineError message={ERRORS[error] ?? 'Sign-in failed. Please try again.'} />}
            {notConfigured && !error && <InlineError message={ERRORS.google_not_configured!} />}
            <a
              href={oauthUrls.google}
              aria-disabled={notConfigured || undefined}
              onClick={(e) => notConfigured && e.preventDefault()}
              className="flex h-10 w-full items-center justify-center gap-2.5 rounded-md border border-line-strong bg-surface text-sm font-medium text-ink hover:bg-subtle aria-disabled:cursor-not-allowed aria-disabled:opacity-55"
            >
              <GoogleMark />
              Continue with Google
            </a>
          </div>
        </div>
        <p className="mt-4 text-center text-xs text-ink-3">You will be redirected to Google to sign in securely.</p>
        <p className="mt-2 text-center text-xs text-ink-3">
          <a href="/privacy.html" className="underline hover:text-ink">Privacy Policy</a>
          {' · '}
          <a href="/terms.html" className="underline hover:text-ink">Terms of Service</a>
        </p>
      </div>
    </div>
  );
}
