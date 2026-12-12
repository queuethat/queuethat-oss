// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import { Button, Card, Checkbox, ConfirmDestructive, Spinner } from '@qm/ui';
import { useEffect, useRef, useState } from 'react';
import { useCurrentOrg } from '@app/features/auth/current.ts';
import { PlanGateNotice } from '@app/features/admin/PlanGateNotice.tsx';
import { useTranslation } from '@app/lib/translation.tsx';
import {
  useCalendarChoices,
  useCalendarConnections,
  useCalendarProviders,
  useDisconnectCalendar,
  useFinishCalendarConnect,
  useStartCalendarConnect,
  useUpdateCalendarConnection,
  type CalendarConnection,
  type CalendarProvider,
} from './api.ts';

const STATE = /^(google|microsoft)\.[0-9a-f]{48}$/;
const PROVIDERS: CalendarProvider[] = ['google', 'microsoft'];
const message = (e: unknown) => (e instanceof Error ? e.message : 'unknown');

/** `code` and `state` from a provider's redirect, `cancelled` for its error return, or null. */
function readReturn(search: string): { state: string; code: string } | 'cancelled' | null {
  const q = new URLSearchParams(search);
  const state = q.get('state');
  const code = q.get('code');
  if (state && code && STATE.test(state)) return { state, code };
  return state || q.get('error') ? 'cancelled' : null;
}

/**
 * `account.calendar` slot (#282): the member connects their own Google or Outlook calendar so its
 * busy time blocks their bookable slots and their bookings appear in it. Shown only when the
 * deployment set up at least one provider. The provider sends the member back to this page with
 * `code` and `state`, which are spent once and removed from the address.
 */
export function CalendarSync() {
  const { t } = useTranslation('calendar-sync');
  const org = useCurrentOrg();
  const providers = useCalendarProviders();
  const connections = useCalendarConnections(org?.id);
  const start = useStartCalendarConnect(org?.id);
  const finish = useFinishCalendarConnect(org?.id);
  // The provider's return, read once: spent below and removed from the address.
  const [back] = useState(() => readReturn(window.location.search));
  const spent = useRef(false);

  useEffect(() => {
    if (!back || spent.current) return;
    spent.current = true;
    window.history.replaceState(window.history.state, '', window.location.pathname);
    if (back !== 'cancelled') finish.mutate(back);
  }, [back, finish]);
  const returned = back === 'cancelled' ? back : null;

  if (!providers.data?.length || !org) return null;
  const connected = new Set(connections.data?.map((c) => c.provider));
  const startError = start.error ? message(start.error) : null;
  const finishError = finish.error ? message(finish.error) : null;

  return (
    <Card className="flex flex-col gap-3" data-testid="calendar-sync">
      <h2 className="text-lg font-semibold">{t('title')}</h2>
      <p className="text-muted">{t('intro')}</p>
      {finish.isPending ? <Spinner label={t('connecting')} /> : null}
      {finish.isSuccess ? <p role="status">{t('connected')}</p> : null}
      {returned || finishError ? (
        <p role="alert" className="font-medium text-danger-strong">
          {t(
            returned
              ? 'error.cancelled'
              : finishError === 'provider_refused'
                ? 'error.refused'
                : 'error.unknown',
          )}
        </p>
      ) : null}
      {startError === 'feature_not_in_plan' ? (
        <PlanGateNotice feature="integrations" />
      ) : startError ? (
        <p role="alert" className="font-medium text-danger-strong">
          {t('error.unknown')}
        </p>
      ) : null}

      {connections.data?.map((c) => (
        <ConnectionRow
          key={c.id}
          connection={c}
          orgId={org.id}
          onReconnect={() => start.mutate(c.provider)}
        />
      ))}

      <div className="flex flex-wrap gap-2">
        {PROVIDERS.filter((p) => providers.data.includes(p) && !connected.has(p)).map((p) => (
          <Button
            key={p}
            variant="secondary"
            loading={start.isPending && start.variables === p}
            onClick={() => start.mutate(p)}
          >
            {t(`connect.${p}`)}
          </Button>
        ))}
      </div>
    </Card>
  );
}

function ConnectionRow({
  connection: c,
  orgId,
  onReconnect,
}: {
  connection: CalendarConnection;
  orgId: string;
  onReconnect: () => void;
}) {
  const { t, i18n } = useTranslation('calendar-sync');
  const update = useUpdateCalendarConnection(orgId);
  const disconnect = useDisconnectCalendar(orgId);
  const [choosing, setChoosing] = useState(false);
  const choices = useCalendarChoices(choosing ? c.id : null);
  const [picked, setPicked] = useState<string[] | null>(null);
  const selected = picked ?? c.busyCalendarIds;
  // 'primary' stands for the account's main calendar until the member picks by id
  const isSelected = (id: string, primary: boolean) =>
    selected.includes(id) || (primary && selected.includes('primary'));
  const time = (iso: string) =>
    new Intl.DateTimeFormat(i18n.language, { timeStyle: 'short', dateStyle: 'medium' }).format(
      new Date(iso),
    );

  return (
    <div
      className="flex flex-col gap-3 rounded-control border border-border p-3"
      data-testid={`calendar-${c.provider}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="font-semibold">{t(`provider.${c.provider}`)}</p>
          {c.status === 'active' ? (
            <p className="text-sm text-muted">
              {c.lastSyncedAt
                ? t('status.synced', { time: time(c.lastSyncedAt) })
                : t('status.pending')}
            </p>
          ) : null}
        </div>
        <ConfirmDestructive
          triggerLabel={t('disconnect.trigger')}
          triggerVariant="secondary"
          title={t('disconnect.title')}
          description={t('disconnect.body')}
          confirmLabel={t('disconnect.confirm')}
          cancelLabel={t('disconnect.keep')}
          onConfirm={() => disconnect.mutateAsync(c.id)}
        />
      </div>

      {c.status === 'reauth_required' ? (
        <div
          role="alert"
          className="flex flex-col gap-2 rounded-control bg-warning-soft p-3 text-warning-strong"
        >
          <p>{t('reauth.body')}</p>
          <Button onClick={onReconnect}>{t('reauth.action')}</Button>
        </div>
      ) : (
        <>
          <Checkbox
            label={t('write.label')}
            hint={t('write.hint')}
            checked={c.writeEvents}
            disabled={update.isPending}
            onChange={(e) =>
              update.mutate({
                id: c.id,
                busyCalendarIds: c.busyCalendarIds,
                writeEvents: e.target.checked,
              })
            }
          />
          {!choosing ? (
            <Button variant="secondary" onClick={() => setChoosing(true)}>
              {t('busy.choose')}
            </Button>
          ) : choices.isLoading ? (
            <Spinner label={t('busy.loading')} />
          ) : choices.error ? (
            <p role="alert" className="font-medium text-danger-strong">
              {t('error.unknown')}
            </p>
          ) : (
            <fieldset className="flex flex-col gap-2">
              <legend className="font-medium">{t('busy.legend')}</legend>
              {choices.data?.map((cal) => (
                <Checkbox
                  key={cal.id}
                  label={cal.primary ? t('busy.primary', { name: cal.name }) : cal.name}
                  checked={isSelected(cal.id, cal.primary)}
                  onChange={(e) => {
                    const ids = (choices.data ?? [])
                      .filter((x) =>
                        x.id === cal.id ? e.target.checked : isSelected(x.id, x.primary),
                      )
                      .map((x) => x.id);
                    setPicked(ids);
                  }}
                />
              ))}
              <Button
                loading={update.isPending}
                disabled={selected.length === 0}
                onClick={() =>
                  update.mutate(
                    { id: c.id, busyCalendarIds: selected, writeEvents: c.writeEvents },
                    {
                      onSuccess: () => {
                        setChoosing(false);
                        setPicked(null);
                      },
                    },
                  )
                }
              >
                {t('busy.save')}
              </Button>
            </fieldset>
          )}
        </>
      )}
    </div>
  );
}
