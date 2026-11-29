import { createFileRoute } from '@tanstack/react-router';
import { loadNamespaces } from '../../lib/i18n.ts';
import { WelcomePage } from '../../features/welcome/WelcomePage.tsx';

export const Route = createFileRoute('/staff/welcome')({
  beforeLoad: () => loadNamespaces('welcome'),
  component: WelcomePage,
});
