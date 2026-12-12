import { createFileRoute } from '@tanstack/react-router';
import { FinderPage } from '../../features/finder/FinderPage.tsx';

export const Route = createFileRoute('/find/$orgSlug')({
  component: function Find() {
    const { orgSlug } = Route.useParams();
    return <FinderPage orgSlug={orgSlug} />;
  },
});
