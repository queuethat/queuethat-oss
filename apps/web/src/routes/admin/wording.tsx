import { createFileRoute } from '@tanstack/react-router';
import { loadNamespaces } from '../../lib/i18n.ts';
import { GuestWordingPage } from '../../features/admin/wording/GuestWordingPage.tsx';

export const Route = createFileRoute('/admin/wording')({
  beforeLoad: () => loadNamespaces('admin-wording'),
  component: GuestWordingPage,
});
