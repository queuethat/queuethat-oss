import { createFileRoute } from '@tanstack/react-router';
import { Branded } from '../../features/branding/Branded.tsx';
import { lastJoinPage, useVisitStatus } from '../../features/guest/api.ts';
import { StatusPage } from '../../features/guest/StatusPage.tsx';

export const Route = createFileRoute('/v/$token')({
  component: function Status() {
    const { token } = Route.useParams();
    // The same query StatusPage runs, so this adds no request: the status carries its location's
    // slug, so a link opened on another device is branded too. This browser's join page covers
    // the moment before the first answer.
    const slug = useVisitStatus(token).data?.location_slug ?? lastJoinPage();
    return (
      <Branded slug={slug}>
        <StatusPage token={token} />
      </Branded>
    );
  },
});
