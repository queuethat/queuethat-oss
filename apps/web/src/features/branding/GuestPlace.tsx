import { useBranding } from './api.ts';

const SEPARATOR = ' · ';

/**
 * Who a guest page is for: the business's logo when it has one, its name, then the location, so a
 * guest sees "Barber & Co / Main Street" on join, status, appointment, booking, kiosk and offer
 * pages alike. `location` comes from the page's own data, so it shows even when branding does not
 * load; `slug` null (a status link opened on another device) leaves out the business. `detail`
 * is the line on a status page. With `heading`, the location is the page's `<h1>` (the kiosk).
 */
export function GuestPlace({
  slug,
  location,
  detail,
  heading = false,
}: {
  slug: string | null;
  location: string;
  detail?: string | null | undefined;
  heading?: boolean;
}) {
  const branding = useBranding(slug).data;
  const business = branding?.orgName && branding.orgName !== location ? branding.orgName : null;
  const place = [location, detail].filter(Boolean).join(' · ');
  return (
    <div className="flex items-center gap-3" data-testid="guest-place">
      {branding?.logoUrl ? (
        <img
          src={branding.logoUrl}
          alt=""
          width={40}
          height={40}
          decoding="async"
          className="size-10 shrink-0 rounded object-contain"
        />
      ) : null}
      <div className="min-w-0">
        {heading ? (
          <>
            {business ? <p className="text-lg font-semibold">{business}</p> : null}
            <h1 className="text-4xl font-bold">{place}</h1>
          </>
        ) : (
          // One line on a phone: the business leads, the location follows, so the form below
          // stays within the first screen.
          <p className="text-lg">
            {business ? (
              <>
                <span className="font-semibold">{business}</span>
                <span className="text-muted">{SEPARATOR}</span>
              </>
            ) : null}
            <span className={business ? 'text-muted' : 'font-semibold'}>{place}</span>
          </p>
        )}
      </div>
    </div>
  );
}
