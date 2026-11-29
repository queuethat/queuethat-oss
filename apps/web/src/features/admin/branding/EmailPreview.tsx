import { PRODUCT_NAME, accessibleTextColor } from '@qm/domain';
import { useTranslation } from '../../../lib/translation.tsx';
import { brandingUrl } from './api.ts';

/**
 * What a guest email looks like with the current logo, colour and note: the same layout the
 * dispatcher renders (packages/providers email layout), drawn from sample words. Not interactive.
 */
export function EmailPreview({
  orgName,
  locationName,
  logoPath,
  colour,
  note,
  showProduct,
}: {
  orgName: string;
  locationName: string;
  logoPath: string | null;
  colour: string;
  note: string;
  showProduct: boolean;
}) {
  const { t } = useTranslation('admin');
  const band = colour || '#16201c';
  return (
    <section aria-labelledby="email-preview-title" className="flex flex-col gap-2">
      <h2 id="email-preview-title" className="text-lg font-semibold">
        {t('branding.email.previewTitle')}
      </h2>
      <p className="text-muted">{t('branding.email.previewHint')}</p>
      <div
        data-testid="email-preview"
        className="max-w-md overflow-hidden rounded border border-current bg-white text-neutral-900"
      >
        <div
          className="flex items-center gap-3 p-4"
          style={{ backgroundColor: band, color: accessibleTextColor(band) }}
        >
          {logoPath ? (
            <img
              src={brandingUrl(logoPath)}
              alt=""
              className="size-10 rounded bg-white object-contain"
            />
          ) : null}
          <div className="flex flex-col">
            <strong>{orgName}</strong>
            <span className="text-sm">{locationName}</span>
          </div>
        </div>
        <div className="flex flex-col gap-3 p-4">
          <p className="text-xl font-bold">{t('branding.email.sampleTitle')}</p>
          <p>{t('branding.email.sampleGreeting')}</p>
          <p>{t('branding.email.sampleBody')}</p>
          <p
            className="rounded p-3 text-center font-bold"
            style={{ backgroundColor: band, color: accessibleTextColor(band) }}
          >
            {t('branding.email.sampleButton')}
          </p>
          <p className="text-sm text-neutral-700">
            {orgName}
            {note.trim() ? <span data-testid="email-preview-note"> · {note.trim()}</span> : null}
          </p>
        </div>
        {showProduct ? (
          <p className="border-t bg-neutral-50 p-3 text-center text-sm text-neutral-700">
            {t('branding.email.powered', { name: PRODUCT_NAME })}
          </p>
        ) : null}
      </div>
    </section>
  );
}
