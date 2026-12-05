import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { UnreadChatProvider } from '../../features/console/chat/Unread.tsx';
import { PHONE_TABS, type PhoneTab } from '../../features/console/phone/tabs.ts';
import { ConsolePage } from '../../features/console/ConsolePage.tsx';

export const Route = createFileRoute('/staff/')({
  validateSearch: (search: Record<string, unknown>): { queue?: string; tab?: PhoneTab } => ({
    ...(typeof search.queue === 'string' ? { queue: search.queue } : {}),
    ...(PHONE_TABS.includes(search.tab as PhoneTab) && search.tab !== 'queue'
      ? { tab: search.tab as PhoneTab }
      : {}),
  }),
  component: StaffConsole,
});

function StaffConsole() {
  const { queue, tab } = Route.useSearch();
  const navigate = useNavigate({ from: '/staff/' });
  return (
    <UnreadChatProvider>
      <ConsolePage
        queueId={queue}
        onQueueChange={(id) =>
          void navigate({
            search: (prev: { queue?: string; tab?: PhoneTab }) => ({ ...prev, queue: id }),
            replace: true,
          })
        }
        tab={tab ?? 'queue'}
        onTab={(next) =>
          void navigate({
            search: (prev: { queue?: string; tab?: PhoneTab }) => ({
              ...prev,
              tab: next === 'queue' ? undefined : next,
            }),
            replace: true,
          })
        }
      />
    </UnreadChatProvider>
  );
}
