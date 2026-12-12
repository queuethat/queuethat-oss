// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { iconShield } from '@qm/ui';
import type { ExtensionAdminPage, ExtensionSlots } from '@app/extensions/types.ts';

/** OpenID Connect single sign-on for staff (#326, ADR 0015). Keep this module light: everything loads lazily. */
export const ssoSlots: ExtensionSlots = {
  'auth.sso': async () => {
    const { loadNamespaces } = await import('@app/lib/i18n.ts');
    await loadNamespaces('sso');
    return { default: (await import('./SsoSignIn.tsx')).SsoSignIn };
  },
  'auth.sso.callback': async () => {
    const { loadNamespaces } = await import('@app/lib/i18n.ts');
    await loadNamespaces('sso');
    return { default: (await import('./SsoCallback.tsx')).SsoCallback };
  },
};

export const ssoAdminPages: ExtensionAdminPage[] = [
  {
    path: 'sso',
    load: async () => {
      const { loadNamespaces } = await import('@app/lib/i18n.ts');
      await loadNamespaces('sso');
      return { default: (await import('./SsoPage.tsx')).SsoPage };
    },
    nav: { group: 'advanced', icon: iconShield, labelKey: 'admin-nav:ee.sso', adminOnly: true },
    roles: ['owner', 'admin'],
  },
];

/** The sidebar label, merged into the app's `admin-nav` strings when they load. */
export const ssoNavStrings = { sso: 'Single sign-on' };
