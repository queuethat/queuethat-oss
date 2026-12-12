// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { Spinner } from '@qm/ui';
import { Link, useNavigate } from '@tanstack/react-router';
import { useEffect, useRef, useState } from 'react';
import { AuthCard } from '@app/features/auth/AuthForm.tsx';
import { supabase } from '@app/lib/supabase.ts';
import { useTranslation } from '@app/lib/translation.tsx';

const ERRORS = [
  'no_sso',
  'invalid_state',
  'provider_unavailable',
  'provider_denied',
  'token_invalid',
  'email_missing',
  'email_not_verified',
  'domain_not_verified',
  'not_a_member',
  'not_allowed',
  'identity_mismatch',
  'org_suspended',
  'rate_limited',
  'failed',
] as const;

/**
 * /auth/sso: where the sso-oidc function sends the browser. Success arrives as a one-time token in the
 * URL fragment, which is removed at once and exchanged for a session; a failure arrives as `?error=`
 * with a code from a closed list.
 */
export function SsoCallback({ next }: { next: string }) {
  const { t } = useTranslation('sso');
  const navigate = useNavigate();
  const started = useRef(false);
  // Read once, during the first render: the fragment is removed from the address bar right after.
  const [arrival] = useState(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const code = new URLSearchParams(window.location.search).get('error');
    const tokenHash = params.get('token_hash');
    const failed =
      code !== null
        ? (ERRORS as readonly string[]).includes(code)
          ? code
          : 'failed'
        : !tokenHash || params.get('type') !== 'magiclink'
          ? 'failed'
          : null;
    return { failed, tokenHash };
  });
  const [verifyError, setVerifyError] = useState(false);
  const error = verifyError ? 'token_invalid' : arrival.failed;

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    // Whatever happens next, the one-time token must not stay in the address bar or the history.
    window.history.replaceState(null, '', window.location.pathname);
    if (arrival.failed !== null || !arrival.tokenHash) return;
    void supabase.auth
      .verifyOtp({ token_hash: arrival.tokenHash, type: 'magiclink' })
      .then(({ error: e }) => {
        if (e) setVerifyError(true);
        else void navigate({ to: next, replace: true });
      });
  }, [arrival, navigate, next]);

  if (error === null) {
    return (
      <AuthCard title={t('callback.title')}>
        <Spinner label={t('callback.working')} />
      </AuthCard>
    );
  }
  return (
    <AuthCard title={t('callback.failedTitle')} error={t(`errors.${error}` as 'errors.failed')}>
      <Link
        to="/auth/sign-in"
        className="inline-flex min-h-target items-center font-medium underline"
      >
        {t('callback.back')}
      </Link>
    </AuthCard>
  );
}
