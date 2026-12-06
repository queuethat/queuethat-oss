import { formatLocalTime } from '@qm/domain';
import { Button, EmptyState, Menu, Sheet } from '@qm/ui';
import { useContext, useRef, useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import type { ConsoleVisit } from '../api.ts';
import { useChatMessages, useConversations, useMarkChatRead } from '../chat/api.ts';
import { ChatPanel } from '../chat/ChatPanel.tsx';
import { UnreadChatContext } from '../chat/Unread.tsx';
import { useRowSwipe } from '../swipe/useRowSwipe.ts';

/**
 * The phone Inbox (slice 5): every conversation with a guest still in the line, unread first. A tap
 * opens the chat in a full sheet; the row's menu opens the guest or marks the thread read.
 */
export function PhoneInbox({
  locationId,
  timeZone,
  visits,
  onOpenGuest,
}: {
  locationId: string;
  timeZone: string;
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
        <ul className="divide-y divide-border overflow-hidden rounded-card border border-border bg-surface">
          {rows.map((c) => (
            <InboxRow
              key={c.visitId}
              visit={byId.get(c.visitId)!}
              preview={c.body}
              at={c.createdAt}
              timeZone={timeZone}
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
        {open ? <ChatPanel visitId={open.id} variant="sheet" /> : null}
      </Sheet>
    </>
  );
}

function InboxRow({
  visit,
  preview,
  at,
  timeZone,
  unread,
  onChat,
  onOpenGuest,
}: {
  visit: ConsoleVisit;
  preview: string;
  at: string;
  timeZone: string;
  unread: number;
  onChat: () => void;
  onOpenGuest: () => void;
}) {
  const { t, i18n } = useTranslation('staff');
  const lines = useChatMessages(visit.id, unread);
  const markRead = useMarkChatRead(visit.id);
  const lastGuest = [...(lines.data ?? [])].reverse().find((m) => m.sender === 'guest')?.id;
  const name = `${visit.ticket} · ${visit.name ?? t('console.noName')}`;
  // Press and hold opens the same menu as the (visually hidden until focused) "..." button.
  const menuSlot = useRef<HTMLSpanElement>(null);
  const { ref, handlers } = useRowSwipe({
    swipe: false,
    hold: true,
    caps: { forward: false, noShow: false, more: true },
    onForward: () => undefined,
    onNoShow: () => undefined,
    onHold: () => {
      const trigger = menuSlot.current?.querySelector<HTMLButtonElement>('button[aria-haspopup]');
      if (trigger && trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
    },
  });
  return (
    <li data-testid="inbox-row">
      <div
        ref={ref}
        {...handlers}
        className="flex select-none items-center gap-2 px-3 [-webkit-touch-callout:none]"
      >
        <span
          aria-hidden="true"
          className={`size-2.5 shrink-0 rounded-full ${unread > 0 ? 'bg-accent' : 'bg-transparent'}`}
        />
        <Button
          variant="quiet"
          className="h-auto min-h-target min-w-0 flex-1 justify-start py-2 text-left"
          onClick={onChat}
        >
          <span className="flex min-w-0 flex-col items-start">
            <span className="max-w-full truncate font-medium">{name}</span>
            <span className="max-w-full truncate font-normal text-muted">{preview}</span>
            {unread > 0 ? (
              <span className="sr-only">{t('console.chat.unread', { count: unread })}</span>
            ) : null}
          </span>
        </Button>
        <span className="shrink-0 text-sm text-muted">
          {formatLocalTime(at, timeZone, i18n.language)}
        </span>
        <span ref={menuSlot} className="flex">
          <Menu
            label={t('console.phone.inboxMenu', { guest: name })}
            trigger="⋯"
            triggerClassName="sr-only focus:not-sr-only focus:min-h-11"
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
        </span>
      </div>
    </li>
  );
}
