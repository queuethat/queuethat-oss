import { googleReviewLink } from '@qm/domain';
import { Button, Checkbox, Input } from '@qm/ui';
import { useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import type { LocationSettings } from './api.ts';

type Review = Pick<LocationSettings, 'reviewRequestEnabled' | 'reviewUrl' | 'reviewDelayMinutes'>;

/**
 * "Ask for a review after the visit" (#276). Every served guest gets the same message: there is no
 * rating filter, because review sites forbid gating. The database accepts only https links on known
 * review sites; the Place ID helper fills in Google's write-review link.
 */
export function ReviewSettings({
  value,
  readOnly,
  onChange,
}: {
  value: Review;
  readOnly: boolean;
  onChange: (next: Partial<Review>) => void;
}) {
  const { t } = useTranslation('admin');
  const [placeId, setPlaceId] = useState('');
  const built = googleReviewLink(placeId);
  return (
    <>
      <Checkbox
        label={t('location.review.enabled')}
        hint={t('location.review.enabledHint')}
        checked={value.reviewRequestEnabled}
        disabled={readOnly}
        onChange={(event) => onChange({ reviewRequestEnabled: event.target.checked })}
      />
      <Input
        label={t('location.review.url')}
        hint={t('location.review.urlHint')}
        type="url"
        inputMode="url"
        maxLength={500}
        pattern="https://.+"
        required={value.reviewRequestEnabled}
        readOnly={readOnly}
        value={value.reviewUrl}
        onChange={(event) => onChange({ reviewUrl: event.target.value })}
      />
      {readOnly ? null : (
        <div className="flex flex-wrap items-end gap-3">
          <div className="min-w-60 flex-1">
            <Input
              label={t('location.review.placeId')}
              hint={t('location.review.placeIdHint')}
              value={placeId}
              onChange={(event) => setPlaceId(event.target.value)}
            />
          </div>
          <Button
            variant="secondary"
            disabled={built === null}
            onClick={() => built && onChange({ reviewUrl: built })}
          >
            {t('location.review.useGoogle')}
          </Button>
        </div>
      )}
      <Input
        label={t('location.review.delay')}
        hint={t('location.review.delayHint')}
        type="number"
        inputMode="numeric"
        min={5}
        max={240}
        required
        readOnly={readOnly}
        value={value.reviewDelayMinutes}
        onChange={(event) =>
          onChange({ reviewDelayMinutes: Math.round(Number(event.target.value)) })
        }
      />
    </>
  );
}
