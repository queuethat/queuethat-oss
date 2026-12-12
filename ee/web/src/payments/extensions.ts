// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { iconCreditCard } from '@qm/ui';
import type { ExtensionAdminPage, ExtensionSlots } from '@app/extensions/types.ts';

/** Desk payments: ask a guest to pay at the counter, and show the pay QR. Keep this module light. */
export const paymentsSlots: ExtensionSlots = {
  'console.payments.request': async () => ({
    default: (await import('./RequestPayment.tsx')).RequestPayment,
  }),
  'console.payments.payCode': async () => ({
    default: (await import('./PayCodeQr.tsx')).PayCodeQr,
  }),
};

/** Connecting the business's own Stripe account; also the page Stripe sends the admin back to. */
export const paymentsAdminPages: ExtensionAdminPage[] = [
  {
    path: 'stripe-connect',
    load: async () => {
      const { loadNamespaces } = await import('@app/lib/i18n.ts');
      await loadNamespaces('payments-connect');
      return { default: (await import('./connect/StripeConnectPage.tsx')).StripeConnectPage };
    },
    nav: {
      group: 'account',
      icon: iconCreditCard,
      labelKey: 'admin-nav:ee.stripeConnect',
      hidden: true,
      under: 'integrations',
    },
    tab: { section: 'connections', labelKey: 'admin-nav:ee.stripeConnect' },
    roles: ['owner', 'admin'],
  },
];

export const paymentsNavStrings = { stripeConnect: 'Stripe payments' };
