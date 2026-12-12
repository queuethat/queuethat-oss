import { createFileRoute, Navigate } from '@tanstack/react-router';
import { ExtensionSlot } from '../../extensions/ExtensionSlot.tsx';
import { safeNext } from '../../features/auth/next.ts';

// Where a single sign-on function sends the browser back (a one-time token in the fragment, or
// `?error=`). The page itself comes from the installed extension; a build without one has no single
// sign-on, so the route sends people to the sign-in page.
export const Route = createFileRoute('/auth/sso')({
  validateSearch: (search): { next?: string } =>
    typeof search.next === 'string' ? { next: search.next } : {},
  component: SsoPage,
});

function SsoPage() {
  const next = safeNext(Route.useSearch().next);
  return (
    <ExtensionSlot name="auth.sso.callback" props={{ next }}>
      <Navigate to="/auth/sign-in" replace />
    </ExtensionSlot>
  );
}
