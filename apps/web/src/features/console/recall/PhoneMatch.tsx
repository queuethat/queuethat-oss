import { Button } from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '../../../lib/translation.tsx';
import { searchGuestsQuery } from '../../admin/guests/api.ts';

/**
 * Add guest (#279): once the phone is a whole valid number, says whether it is on the guest list
 * and offers the saved first name. Staff-only (`api.search_guests`, contacts masked); it asks once
 * per finished number, not per keystroke. The add itself links the visit in the database.
 */
export function PhoneMatch({
  locationId,
  phone,
  name,
  onUseName,
}: {
  locationId: string | undefined;
  /** E.164, only when the number is valid. */
  phone: string | null;
  name: string;
  onUseName: (name: string) => void;
}) {
  const { t, i18n } = useTranslation('staff');
  const found = useQuery({
    ...searchGuestsQuery(locationId ?? '', phone ?? ''),
    enabled: Boolean(locationId && phone),
    staleTime: 60_000,
  }).data;
  const guest = found?.length === 1 ? found[0] : undefined;
  if (!phone || !guest) return null;
  const last = guest.lastVisitAt
    ? new Date(guest.lastVisitAt).toLocaleDateString(i18n.language, {
        day: 'numeric',
        month: 'short',
      })
    : '';
  const saved = guest.name?.trim() ?? '';
  return (
    <div className="flex flex-wrap items-center gap-2" role="status" data-testid="phone-match">
      <span>
        {t('console.recall.onList', {
          name: saved || t('console.recall.noName'),
          count: guest.visitCount,
        })}
        {last ? ` ${t('console.recall.last', { date: last })}` : ''}
      </span>
      {saved && saved.toLowerCase() !== name.trim().toLowerCase() ? (
        <Button variant="secondary" onClick={() => onUseName(saved)}>
          {t('console.recall.useName', { name: saved })}
        </Button>
      ) : null}
    </div>
  );
}
