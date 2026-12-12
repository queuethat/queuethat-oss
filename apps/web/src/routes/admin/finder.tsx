import { createFileRoute } from '@tanstack/react-router';
import { FinderPage } from '../../features/admin/finder/FinderPage.tsx';

export const Route = createFileRoute('/admin/finder')({
  component: FinderPage,
});
