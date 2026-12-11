import { Button, Dialog, Input } from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from '../../../../lib/translation.tsx';
import { memberVideoLinksQuery, useSetMemberVideoLink } from './api.ts';

const KNOWN_ERRORS = ['permission_denied', 'video_link_invalid'];

/**
 * An owner sets a member's own meeting link (#277). Guests called by that member get it instead of
 * the service's link, while they are called or being served.
 */
export function MemberVideoLink({
  orgId,
  membershipId,
  name,
}: {
  orgId: string;
  membershipId: string;
  name: string;
}) {
  const { t } = useTranslation('admin-team');
  const links = useQuery(memberVideoLinksQuery(orgId));
  const save = useSetMemberVideoLink(orgId);
  const [open, setOpen] = useState(false);
  const [link, setLink] = useState('');
  const current = links.data?.[membershipId] ?? '';
  const failure = save.error
    ? `video.errors.${KNOWN_ERRORS.includes(save.error.message) ? save.error.message : 'unknown'}`
    : null;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    save.mutate({ membershipId, link }, { onSuccess: () => setOpen(false) });
  };

  return (
    <>
      <Button
        variant="secondary"
        aria-label={t('video.triggerFor', { name })}
        onClick={() => {
          save.reset();
          setLink(current);
          setOpen(true);
        }}
      >
        {current ? t('video.triggerSet') : t('video.trigger')}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={t('video.title', { name })}
        description={t('video.description')}
      >
        <form className="flex flex-col gap-4" onSubmit={submit}>
          <Input
            label={t('video.label')}
            hint={t('video.hint')}
            type="url"
            inputMode="url"
            maxLength={300}
            pattern="https://.*"
            value={link}
            onChange={(event) => setLink(event.target.value)}
          />
          <p role="alert" className="font-medium text-danger-strong empty:hidden">
            {failure ? t(failure as 'video.errors.unknown') : null}
          </p>
          <div className="flex justify-end gap-3">
            <Button variant="secondary" onClick={() => setOpen(false)}>
              {t('video.cancel')}
            </Button>
            <Button type="submit" loading={save.isPending} loadingLabel={t('video.saving')}>
              {t('video.save')}
            </Button>
          </div>
        </form>
      </Dialog>
    </>
  );
}
