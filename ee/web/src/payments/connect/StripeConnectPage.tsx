// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { Badge, Button, Card, ConfirmDestructive, PageHeader, Skeleton } from '@qm/ui';
import { useEffect, useRef } from 'react';
import { useCurrentOrg } from '@app/features/auth/current.ts';
import { useTranslation } from '@app/lib/translation.tsx';
import { useConnectState, useDisconnect, useFinishConnect, useStartConnect } from './api.ts';

const KNOWN = [
  'permission_denied',
  'not_found',
  'account_in_use',
  'stripe_refused',
  'not_configured',
  'not_authenticated',
  'invalid_input',
];
const errorKey = (e: Error | null) =>
  e ? (`errors.${KNOWN.includes(e.message) ? e.message : 'failed'}` as 'errors.failed') : null;

/**
 * `/admin/x/stripe-connect`: connect the business's own Stripe account so guest deposits and no-show fees
 * go to it. Stripe sends the admin back here with `?code=&state=`; the page finishes the round trip once
 * and clears the address.
 */
export function StripeConnectPage() {
  const { t } = useTranslation('payments-connect');
  const org = useCurrentOrg();
  const state = useConnectState(org?.id);
  if (!org || !state.data) return <Skeleton label={t('loading')} rows={2} />;
  const canManage = org.role === 'owner' || org.role === 'admin';
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-8">
      <PageHeader title={t('title')} description={t('intro')} />
      <ConnectCard
        orgId={org.id}
        canManage={canManage}
        status={state.data.status}
        currency={state.data.currency}
      />
    </div>
  );
}

function ConnectCard({
  orgId,
  canManage,
  status,
  currency,
}: {
  orgId: string;
  canManage: boolean;
  status: 'none' | 'ready' | 'needs_action' | 'revoked';
  currency: string | null;
}) {
  const { t } = useTranslation('payments-connect');
  const start = useStartConnect(orgId);
  const finish = useFinishConnect(orgId);
  const disconnect = useDisconnect(orgId);
  const finishing = useRef(false);

  // Back from Stripe: spend the state once, then drop it from the address so a reload cannot repeat it.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const code = q.get('code');
    const returned = q.get('state');
    if (!code || !returned || finishing.current) return;
    finishing.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    finish.mutate({ state: returned, code });
  }, [finish]);

  const failure = errorKey(start.error ?? finish.error ?? disconnect.error);
  return (
    <Card className="flex flex-col gap-4" data-testid="stripe-connect">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-lg font-semibold">{t('card.title')}</h2>
        <Badge
          tone={status === 'ready' ? 'success' : status === 'needs_action' ? 'warning' : 'neutral'}
        >
          {t(`status.${status}`)}
        </Badge>
      </div>
      <p>{t(`hint.${status}`, { currency: currency?.toUpperCase() ?? '' })}</p>
      {failure ? (
        <p role="alert" className="text-danger">
          {t(failure)}
        </p>
      ) : null}
      {finish.isPending ? <p role="status">{t('finishing')}</p> : null}
      {!canManage ? (
        <p className="text-muted">{t('readOnly')}</p>
      ) : (
        <div className="flex flex-wrap gap-3">
          {status !== 'ready' ? (
            <Button
              loading={start.isPending}
              loadingLabel={t('connecting')}
              onClick={() =>
                start.mutate(undefined, { onSuccess: (url) => window.location.assign(url) })
              }
            >
              {t(status === 'none' ? 'connect' : 'reconnect')}
            </Button>
          ) : null}
          {status === 'ready' || status === 'needs_action' ? (
            <ConfirmDestructive
              triggerLabel={t('disconnect.action')}
              triggerVariant="secondary"
              cancelLabel={t('disconnect.cancel')}
              title={t('disconnect.title')}
              description={t('disconnect.body')}
              confirmLabel={t('disconnect.confirm')}
              onConfirm={() => disconnect.mutate()}
            />
          ) : null}
        </div>
      )}
    </Card>
  );
}
