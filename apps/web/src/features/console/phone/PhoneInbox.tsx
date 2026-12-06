import { Badge, Button, EmptyState, Menu, Sheet } from '@qm/ui';
import { useContext, useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import type { ConsoleVisit } from '../api.ts';
import { useChatMessages, useConversations, useMarkChatRead } from '../chat/api.ts';
import { ChatPanel } from '../chat/ChatPanel.tsx';
import { UnreadChatContext } from '../chat/Unread.tsx';

/**
 * The phone Inbox (slice 5): every conversation with a guest still in the line, unread first. A tap
 * opens the chat in a full sheet; the row's menu opens the guest or marks the thread read.
 */
export function PhoneInbox({
  locationId,
  visits,
  onOpenGuest,
}: {
  locationId: string;
  visits: ConsoleVisit[];
  onOpenGuest: (visitId: string) => void;
}) {
  const { t } = useTranslation('staff');
  const unread = useContext(UnreadChatContext);
  const conversations = useConversations(locationId);
  const [chat, setChat] = useState<string | null>(null);
  const byId = new Map(visits.map((v) => [v.id, v]));
  const rows = (conversations.data ?? [])
    .filter((c) => byId.has(c.visitId))
    .sort((a, b) => Number((unread[b.visitId] ?? 0) > 0) - Number((unread[a.visitId] ?? 0) > 0));
  const open = chat ? byId.get(chat) : undefined;
  return (
    <>
      {rows.length === 0 ? (
        <EmptyState title={t('console.phone.inboxEmpty')} />
      ) : (
        <ul className="flex flex-col gap-2">
          {rows.map((c) => (
            <InboxRow
              key={c.visitId}
              visit={byId.get(c.visitId)!}
              preview={c.body}
              unread={unread[c.visitId] ?? 0}
              onChat={() => setChat(c.visitId)}
              onOpenGuest={() => onOpenGuest(c.visitId)}
            />
          ))}
        </ul>
      )}
      <Sheet
        open={!!open}
        onOpenChange={(next) => (next ? undefined : setChat(null))}
        title={
          open ? `${open.ticket} · ${open.name ?? t('console.noName')}` : t('console.chat.title')
        }
        detents={['full']}
        resizeLabel={t('console.phone.sheetResize')}
        closeLabel={t('console.phone.sheetClose')}
      >
        {open ? <ChatPanel visitId={open.id} /> : null}
      </Sheet>
    </>
  );
}

function InboxRow({
  visit,
  preview,
  unread,
  onChat,
  onOpenGuest,
}: {
  visit: ConsoleVisit;
  preview: string;
  unread: number;
  onChat: () => void;
  onOpenGuest: () => void;
}) {
  const { t } = useTranslation('staff');
  const lines = useChatMessages(visit.id, unread);
  const markRead = useMarkChatRead(visit.id);
  const lastGuest = [...(lines.data ?? [])].reverse().find((m) => m.sender === 'guest')?.id;
  const name = `${visit.ticket} · ${visit.name ?? t('console.noName')}`;
  return (
    <li className="flex items-stretch gap-2" data-testid="inbox-row">
      <Button variant="secondary" className="min-w-0 flex-1 justify-between" onClick={onChat}>
        <span className="flex min-w-0 flex-col items-start text-left">
          <span className="truncate font-medium">{name}</span>
          <span className="max-w-full truncate text-muted">{preview}</span>
        </span>
        {unread > 0 ? (
          <Badge tone="info" aria-label={t('console.chat.unread', { count: unread })}>
            {unread}
          </Badge>
        ) : null}
      </Button>
      <Menu
        label={t('console.phone.inboxMenu', { guest: name })}
        trigger="⋯"
        items={[
          { id: 'guest', label: t('console.phone.openGuest'), onSelect: onOpenGuest },
          ...(unread > 0 && lastGuest !== undefined
            ? [
                {
                  id: 'read',
                  label: t('console.phone.markRead'),
                  onSelect: () => markRead.mutate(lastGuest),
                },
              ]
            : []),
        ]}
      />
    </li>
  );
}
