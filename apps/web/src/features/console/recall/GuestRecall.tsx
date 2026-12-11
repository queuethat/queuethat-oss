import { Badge, Button, Card, Icon, LinkButton, iconRefresh } from '@qm/ui';
import { Link } from '@tanstack/react-router';
import { useTranslation } from '../../../lib/translation.tsx';
import { useGuestRecall, useLinkVisitGuest, type GuestRecall as Recall } from './api.ts';

/**
 * The returning-guest card in the guest sheet (#279): past visits, the last service and provider,
 * tags and the newest notes. A possible match (the guest typed a number on the guest list) is
 * labelled as unconfirmed with one button to link it once staff have checked with the guest.
 * Renders nothing for a new guest.
 */
export function GuestRecall({ visitId }: { visitId: string }) {
  const recall = useGuestRecall(visitId).data;
  if (!recall) return null;
  return <RecallCard visitId={visitId} recall={recall} />;
}

export function RecallCard({ visitId, recall }: { visitId: string; recall: Recall }) {
  const { t, i18n } = useTranslation('staff');
  const link = useLinkVisitGuest(visitId);
  const name = recall.name ?? t('console.recall.noName');
  const last = recall.lastVisitAt
    ? new Date(recall.lastVisitAt).toLocaleDateString(i18n.language, {
        day: 'numeric',
        month: 'short',
      })
    : null;
  const possible = recall.match === 'possible';
  return (
    <Card className="flex flex-col gap-2" data-testid="guest-recall">
      <h3 className="flex items-center gap-2 font-semibold">
        <Icon icon={iconRefresh} size="sm" />
        {possible
          ? t('console.recall.possibleTitle', { name })
          : t('console.recall.title', { name })}
      </h3>
      {possible ? <p className="text-sm text-muted">{t('console.recall.possibleBody')}</p> : null}
      <p>
        {recall.pastVisits === 0
          ? t('console.recall.noPast')
          : t('console.recall.past', { count: recall.pastVisits })}
        {last ? ` ${t('console.recall.last', { date: last })}` : ''}
        {recall.lastService
          ? ` ${t('console.recall.service', { service: recall.lastService })}`
          : ''}
        {recall.lastProvider
          ? ` ${t('console.recall.provider', { provider: recall.lastProvider })}`
          : ''}
      </p>
      {recall.tags.length > 0 ? (
        <ul className="flex flex-wrap gap-1" aria-label={t('console.recall.tags')}>
          {recall.tags.map((tag) => (
            <li key={tag}>
              <Badge tone="info">{tag}</Badge>
            </li>
          ))}
        </ul>
      ) : null}
      {recall.notes.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm" aria-label={t('console.recall.notes')}>
          {recall.notes.map((note, i) => (
            <li key={i} className="whitespace-pre-wrap">
              {note}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {possible ? (
          <Button loading={link.isPending} onClick={() => link.mutate()}>
            {t('console.recall.link', { name })}
          </Button>
        ) : null}
        <LinkButton
          variant="secondary"
          render={(p) => (
            <Link to="/admin/guests/$guestId" params={{ guestId: recall.guestId }} {...p} />
          )}
        >
          {t('console.recall.profile')}
        </LinkButton>
      </div>
      {link.isError ? (
        <p role="alert" className="text-sm text-danger-strong">
          {t('console.recall.linkFailed')}
        </p>
      ) : null}
    </Card>
  );
}
