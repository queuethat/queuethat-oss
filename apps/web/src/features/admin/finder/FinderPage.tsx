import {
  Badge,
  Button,
  Card,
  Checkbox,
  ConfirmDestructive,
  Input,
  PageHeader,
  Spinner,
} from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import { useCurrentOrg } from '../../auth/current.ts';
import { publicFinderUrl } from '../poster/url.ts';
import { ImportCard } from './ImportCard.tsx';
import {
  finderQuery,
  isPublicSlug,
  suggestSlug,
  useSetListed,
  useSetPublicSlug,
  type FinderLocation,
} from './api.ts';

const KNOWN_ERRORS = ['slug_taken', 'invalid_input', 'permission_denied'];

/**
 * `/admin/finder` (#139): the organization's location finder. Admins choose its address
 * (`/find/{slug}`), see which locations guests will find there and hide any of them.
 */
export function FinderPage() {
  const { t } = useTranslation('admin');
  const org = useCurrentOrg();
  const finder = useQuery({ ...finderQuery(org?.id ?? ''), enabled: !!org });
  const canEdit = org?.role === 'admin' || org?.role === 'owner';

  if (!org || finder.isPending) return <Spinner label={t('finder.loading')} />;
  if (finder.isError) return <p role="alert">{t('finder.failed')}</p>;
  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-4 pb-8">
      <PageHeader
        title={t('finder.title')}
        description={canEdit ? t('finder.description') : t('finder.readOnly')}
      />
      <AddressCard
        orgId={org.id}
        orgName={org.name}
        saved={finder.data.publicSlug}
        listedCount={finder.data.locations.filter((l) => l.listed).length}
        canEdit={canEdit}
      />
      <LocationsCard orgId={org.id} locations={finder.data.locations} canEdit={canEdit} />
      {canEdit ? <ImportCard orgId={org.id} locations={finder.data.locations} /> : null}
    </div>
  );
}

function AddressCard({
  orgId,
  orgName,
  saved,
  listedCount,
  canEdit,
}: {
  orgId: string;
  orgName: string;
  saved: string | null;
  listedCount: number;
  canEdit: boolean;
}) {
  const { t } = useTranslation('admin');
  const save = useSetPublicSlug(orgId);
  const [slug, setSlug] = useState(saved ?? suggestSlug(orgName));
  const [copied, setCopied] = useState(false);
  const valid = isPublicSlug(slug);
  const url = saved ? publicFinderUrl(saved) : null;
  const failure = save.error
    ? `errors.${KNOWN_ERRORS.includes(save.error.message) ? save.error.message : 'unknown'}`
    : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!canEdit || !valid || slug === saved) return;
    setCopied(false);
    save.mutate(slug);
  };

  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t('finder.address')}</h2>
      <p className="text-muted">
        {saved ? t('finder.onExplain', { count: listedCount }) : t('finder.offExplain')}
      </p>
      <form className="flex flex-wrap items-end gap-3" onSubmit={submit}>
        <div className="min-w-60 flex-1">
          <Input
            label={t('finder.slug')}
            hint={t('finder.slugHint')}
            value={slug}
            maxLength={64}
            readOnly={!canEdit}
            autoCapitalize="none"
            spellCheck={false}
            error={slug !== '' && !valid ? t('finder.slugInvalid') : undefined}
            onChange={(event) => {
              save.reset();
              setSlug(event.target.value.toLowerCase());
            }}
          />
        </div>
        {canEdit ? (
          <Button type="submit" disabled={!valid || slug === saved || save.isPending}>
            {saved ? t('finder.rename') : t('finder.turnOn')}
          </Button>
        ) : null}
      </form>
      {saved && slug !== saved && valid ? (
        <p className="text-muted">{t('finder.renameHint')}</p>
      ) : null}
      <p role="alert" className="font-medium text-danger-strong empty:hidden">
        {failure ? t(failure as 'errors.unknown') : null}
      </p>
      {url ? (
        <div className="flex flex-wrap items-center gap-3">
          <a
            className="break-all font-medium underline"
            href={url}
            target="_blank"
            rel="noreferrer"
          >
            {url}
          </a>
          <Button
            variant="secondary"
            onClick={() =>
              void navigator.clipboard?.writeText(url).then(
                () => setCopied(true),
                () => {},
              )
            }
          >
            {t('finder.copy')}
          </Button>
          {canEdit ? (
            <ConfirmDestructive
              triggerLabel={t('finder.turnOff')}
              title={t('finder.turnOffTitle')}
              description={t('finder.turnOffDescription')}
              confirmLabel={t('finder.turnOffConfirm')}
              cancelLabel={t('finder.cancel')}
              triggerVariant="secondary"
              onConfirm={() => save.mutateAsync(null)}
            />
          ) : null}
          <p role="status" className="empty:hidden">
            {copied ? t('finder.copied') : null}
          </p>
        </div>
      ) : null}
    </Card>
  );
}

function LocationsCard({
  orgId,
  locations,
  canEdit,
}: {
  orgId: string;
  locations: FinderLocation[];
  canEdit: boolean;
}) {
  const { t } = useTranslation('admin');
  const setListed = useSetListed(orgId);
  // The box follows the click at once; a failed save puts it back.
  const [shown, setShown] = useState<Record<string, boolean>>({});
  const toggle = (id: string, listed: boolean) => {
    setShown((s) => ({ ...s, [id]: listed }));
    setListed.mutate(
      { id, listed },
      {
        onError: () =>
          setShown((s) => {
            const { [id]: _dropped, ...rest } = s;
            return rest;
          }),
      },
    );
  };
  return (
    <Card className="flex flex-col gap-3">
      <h2 className="text-lg font-semibold">{t('finder.locations')}</h2>
      <p className="text-muted">{t('finder.locationsHint')}</p>
      <ul className="flex flex-col gap-2" data-testid="finder-locations">
        {locations.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center justify-between gap-2">
            <Checkbox
              label={l.name}
              checked={shown[l.id] ?? l.listed}
              disabled={!canEdit}
              onChange={(event) => toggle(l.id, event.target.checked)}
            />
            <span className="flex flex-wrap items-center gap-2 text-muted">
              {[l.city, l.postalCode].filter(Boolean).join(' ') || t('finder.noCity')}
              {l.hasPosition ? null : <Badge tone="warning">{t('finder.noPosition')}</Badge>}
            </span>
          </li>
        ))}
      </ul>
      <p role="alert" className="font-medium text-danger-strong empty:hidden">
        {setListed.isError ? t('finder.listedFailed') : null}
      </p>
    </Card>
  );
}
