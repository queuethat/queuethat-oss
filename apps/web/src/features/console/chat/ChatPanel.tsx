import { Button, Input } from '@qm/ui';
import { useContext, useEffect, useRef, useState } from 'react';
import { haptic } from '../../../lib/haptics.ts';
import { useTranslation } from '../../../lib/translation.tsx';
import { useChatMessages, useMarkChatRead, useSendStaffMessage } from './api.ts';
import { UnreadChatContext } from './Unread.tsx';

const QUICK = ['onOurWay', 'comeToDesk'] as const;
export const CHAT_MAX = 500;

/**
 * Chat with the guest in the visit sheet (G-15): the thread, two quick replies and a text box.
 * Opening the sheet marks what the guest said as read. Chat is off per queue; the database says so
 * with `chat_disabled`.
 */
export function ChatPanel({
  visitId,
  variant = 'panel',
}: {
  visitId: string;
  /** `sheet`: the phone's full-height chat: bubbles scroll above quick replies and the composer, pinned to the bottom. */
  variant?: 'panel' | 'sheet';
}) {
  const { t } = useTranslation('staff');
  const unread = useContext(UnreadChatContext)[visitId] ?? 0;
  const messages = useChatMessages(visitId, unread);
  const send = useSendStaffMessage(visitId);
  const markRead = useMarkChatRead(visitId);
  const [draft, setDraft] = useState('');
  const lines = messages.data ?? [];
  const lastGuestLine = [...lines].reverse().find((m) => m.sender === 'guest');
  const lastGuest = lastGuestLine?.id;
  // The database answers a texting guest by text; say so before staff type.
  const byText = lastGuestLine !== undefined && lastGuestLine.via !== 'web';
  const { mutate: mark } = markRead;
  // A tick when a guest message arrives while the chat is open, not for the ones already there.
  const seen = useRef<number | string | undefined | null>(null);
  useEffect(() => {
    if (messages.data === undefined) return;
    if (seen.current !== null && lastGuest !== seen.current && lastGuest !== undefined)
      haptic('tick');
    seen.current = lastGuest;
  }, [messages.data, lastGuest]);
  useEffect(() => {
    if (unread > 0 && lastGuest !== undefined) mark(lastGuest);
  }, [unread, lastGuest, mark]);
  const sheet = variant === 'sheet';
  const end = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (sheet) end.current?.scrollIntoView?.({ block: 'end' });
  }, [sheet, lines.length]);
  const post = (body: string) => {
    const text = body.trim();
    if (text) send.mutate(text, { onSuccess: () => setDraft('') });
  };
  return (
    <section
      className={sheet ? 'flex h-full min-h-0 flex-col gap-2' : 'flex flex-col gap-2'}
      aria-labelledby={`chat-${visitId}`}
    >
      <h3 id={`chat-${visitId}`} className={sheet ? 'sr-only' : 'font-medium'}>
        {t('console.chat.title')}
      </h3>
      <ul
        aria-live="polite"
        className={
          sheet
            ? 'flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto overscroll-contain py-2'
            : 'flex max-h-48 flex-col gap-1 overflow-y-auto'
        }
      >
        {lines.length === 0 ? <li>{t('console.chat.empty')}</li> : null}
        {lines.map((m) =>
          sheet ? (
            <li
              key={m.id}
              className={`max-w-[80%] rounded-card px-3 py-2 ${
                m.sender === 'staff'
                  ? 'self-end bg-primary text-on-primary'
                  : 'self-start border border-border bg-surface'
              }`}
            >
              <span className="sr-only">{t(`console.chat.from.${m.sender}`)}: </span>
              {m.body}
              {m.via !== 'web' ? (
                <span className="block text-sm opacity-80">{t('console.chat.byText')}</span>
              ) : null}
            </li>
          ) : (
            <li key={m.id} className={m.sender === 'staff' ? 'text-right' : undefined}>
              <span className="font-medium">{t(`console.chat.from.${m.sender}`)}: </span>
              {m.body}
              {m.via !== 'web' ? (
                <span className="text-sm text-muted"> ({t('console.chat.byText')})</span>
              ) : null}
            </li>
          ),
        )}
        <li ref={end} aria-hidden="true" className="h-0" />
      </ul>
      {byText ? <p className="shrink-0 text-sm">{t('console.chat.repliesByText')}</p> : null}
      <div className="flex shrink-0 flex-wrap gap-2">
        {QUICK.map((key) => (
          <Button
            key={key}
            variant="secondary"
            disabled={send.isPending}
            onClick={() => post(t(`console.chat.quick.${key}`))}
          >
            {t(`console.chat.quick.${key}`)}
          </Button>
        ))}
      </div>
      <form
        className="flex shrink-0 items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          post(draft);
        }}
      >
        <div className="flex-1">
          <Input
            label={t('console.chat.message')}
            value={draft}
            maxLength={CHAT_MAX}
            hint={
              !sheet || draft.length >= CHAT_MAX - 50
                ? t('console.chat.count', { count: draft.length, max: CHAT_MAX })
                : undefined
            }
            onChange={(event) => setDraft(event.target.value)}
          />
        </div>
        <Button type="submit" disabled={draft.trim() === '' || send.isPending}>
          {t('console.chat.send')}
        </Button>
      </form>
      {send.isError ? (
        <p role="alert">
          {send.error.message === 'chat_disabled'
            ? t('console.chat.disabled')
            : send.error.message === 'template_guard'
              ? t('console.chat.textRefused')
              : send.error.message === 'suppressed'
                ? t('console.chat.optedOut')
                : t('console.chat.failed')}
        </p>
      ) : null}
    </section>
  );
}
