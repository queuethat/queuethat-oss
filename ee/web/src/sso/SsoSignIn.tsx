// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { Button } from '@qm/ui';
import { useTranslation } from '@app/lib/translation.tsx';
import { ssoStartUrl } from './api.ts';

/**
 * "Continue with single sign-on" on the sign-in page. It takes the typed address, so the page never
 * learns which provider an organisation uses: the sso-oidc function answers by domain.
 */
export function SsoSignIn({ getEmail }: { getEmail: () => string | null }) {
  const { t } = useTranslation('sso');
  return (
    <Button
      variant="secondary"
      onClick={() => {
        const email = getEmail();
        if (email) window.location.assign(ssoStartUrl({ email }));
      }}
    >
      {t('signIn.button')}
    </Button>
  );
}
