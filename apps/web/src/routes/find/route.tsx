import { createFileRoute } from '@tanstack/react-router';
import { GuestLayout } from '../../layouts/GuestLayout.tsx';
import { loadNamespaces } from '../../lib/i18n.ts';

// `/find/:orgSlug` (#136) is printed on posters and linked from websites. Never rename or move it (I-10).
export const Route = createFileRoute('/find')({
  beforeLoad: () => loadNamespaces('guest-finder'),
  component: GuestLayout,
});
