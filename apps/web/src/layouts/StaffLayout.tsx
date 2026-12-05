import { ToastProvider } from '@qm/ui';
import { Outlet } from '@tanstack/react-router';
import { useTranslation } from '../lib/translation.tsx';
import { useIsPhone } from '../lib/viewport.ts';
import { BrandLink } from './BrandLink.tsx';
import { LocationSwitcher } from '../features/auth/LocationSwitcher.tsx';
import { AccountMenu } from '../features/auth/AccountMenu.tsx';
import { SessionLimits } from '../features/auth/SessionLimits.tsx';
import { ChangePasswordLink } from '../features/auth/ChangePasswordLink.tsx';
import { SignOutButton } from '../features/auth/SignOutButton.tsx';
import { MfaRequiredBanner } from '../features/auth/mfa/MfaRequiredBanner.tsx';
import { AdminShell } from '../features/admin/layout/AdminShell.tsx';
import { DeletionBanner } from '../features/admin/settings/danger/DeletionBanner.tsx';
import { SuspendedBanner } from '../features/admin/support/SuspendedBanner.tsx';
import { HelpLink } from '../features/admin/support/HelpLink.tsx';
import { ContactSupportButton } from '../features/admin/support/ContactSupport.tsx';
import { isNative } from '../lib/platform.ts';
import { ExtensionBanners } from '../extensions/ExtensionBanners.tsx';

/** Staff console and admin: tablet-first (768-1280px), large targets. */
export function StaffLayout({ area }: { area: 'staff' | 'admin' | 'onboarding' | 'auth' }) {
  const { t } = useTranslation('common');
  // The phone console has its own header (line name) and keeps account and location in More, so the
  // brand, location and account rows would cost ~150 px of a 844 px screen for nothing.
  const phoneConsole = useIsPhone() && area === 'staff';
  return (
    <ToastProvider
      regionLabel={t('toast.region')}
      dismissLabel={t('toast.dismiss')}
      undoLabel={t('toast.undo')}
      // The console's Call next sits low on a phone; an Undo toast there would cover it (#81).
      placement={area === 'staff' ? 'top-on-phone' : 'bottom'}
    >
      <div className="layout-staff" data-layout={area}>
        {area === 'auth' ? null : <SessionLimits />}
        {area === 'auth' ? null : (
          // Printed pages (the QR poster) are just the page.
          <div className="print:hidden">
            {area === 'staff' || area === 'admin' ? (
              <>
                {area === 'admin' ? <DeletionBanner /> : null}
                <SuspendedBanner />
                <MfaRequiredBanner />
                {/* Hosted banners can carry plans and prices; the native app shows none (U5). */}
                {isNative() ? null : <ExtensionBanners area={area} />}
              </>
            ) : (
              <ExtensionBanners area="onboarding" />
            )}
            {phoneConsole ? null : (
              <header className="flex flex-col gap-3 px-6 pt-4 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
                {/* Brand over the location, not beside it: side by side it pushed the one-row header past its
                  width at 1280 px and dropped Sign out to a second row. */}
                <div className="flex flex-col items-start gap-1">
                  <BrandLink linked={area !== 'onboarding'} />
                  {area === 'onboarding' ? null : <LocationSwitcher />}
                </div>
                <div className="flex flex-wrap items-center justify-end gap-2 sm:gap-3">
                  {area === 'admin' ? (
                    <>
                      <HelpLink />
                      <AccountMenu />
                    </>
                  ) : area === 'staff' ? (
                    // #81: the console shares the admin's one account menu (switch operator, PIN,
                    // password, support), so a phone opens on the line, not on tablet buttons.
                    <AccountMenu />
                  ) : (
                    <>
                      <ContactSupportButton />
                      <ChangePasswordLink />
                      <SignOutButton />
                    </>
                  )}
                </div>
              </header>
            )}
          </div>
        )}
        {area === 'admin' ? (
          <div className="px-6 pt-2 print:p-0">
            <AdminShell>
              <Outlet />
            </AdminShell>
          </div>
        ) : (
          <main>
            <Outlet />
          </main>
        )}
      </div>
    </ToastProvider>
  );
}
