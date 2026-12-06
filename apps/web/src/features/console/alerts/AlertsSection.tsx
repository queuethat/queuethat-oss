import { AnnouncementBanner, Select, Switch } from '@qm/ui';
import { useEffect, useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import { getOperator } from '../../operator/session.ts';
import {
  ALERT_KINDS,
  useAlertPrefs,
  useSetAlertPrefs,
  type AlertKind,
  type AlertScope,
} from './api.ts';
import {
  alertSupport,
  isRegisteredHere,
  registerThisDevice,
  unregisterThisDevice,
  type AlertSupport,
} from './device.ts';

/**
 * More > Alerts: get a generic alert on this device when a guest joins, arrives or writes. The
 * device switch registers this browser (installed web app) or the iPhone app; the kind and scope
 * choices follow the member to every device. Nothing here names a guest: the alert carries only the
 * location and how many are waiting.
 */
export function AlertsSection({
  orgId,
  locationId,
  compact = false,
}: {
  orgId: string;
  locationId: string;
  /** Inside a titled group (phone More): no heading of its own and a one-line intro. */
  compact?: boolean;
}) {
  const { t } = useTranslation('staff');
  const prefs = useAlertPrefs(orgId);
  const setPrefs = useSetAlertPrefs(orgId);
  const [support, setSupport] = useState<AlertSupport | null>(null);
  const [on, setOn] = useState(isRegisteredHere);
  const [step, setStep] = useState<'idle' | 'working' | 'failed' | 'denied'>('idle');

  useEffect(() => {
    void alertSupport().then(setSupport);
  }, []);

  const toggle = async (next: boolean) => {
    setStep('working');
    try {
      if (next) await registerThisDevice(orgId, locationId);
      else await unregisterThisDevice();
      setOn(next);
      setStep('idle');
    } catch (error) {
      setStep((error as Error).message === 'denied' ? 'denied' : 'failed');
      void alertSupport().then(setSupport);
    }
  };

  // A shared tablet signs in as one account and people take turns with a PIN: alerts follow a person's
  // own phone, so under an operator the section only explains that.
  if (getOperator()) {
    return (
      <section aria-label={t('alerts.title')} className="flex flex-col gap-2">
        {compact ? null : <h2 className="text-lg font-bold">{t('alerts.title')}</h2>}
        <p role="status" className="text-sm">
          {t('alerts.operator')}
        </p>
      </section>
    );
  }

  const blocked = support === 'blocked' || support === 'native_blocked' || step === 'denied';
  const usable = support === 'available' || support === 'native';
  const current = prefs.data;
  const flip = (kind: AlertKind) => {
    if (!current) return;
    const types = current.types.includes(kind)
      ? current.types.filter((k) => k !== kind)
      : [...current.types, kind];
    setPrefs.mutate({ ...current, types });
  };

  return (
    <section aria-label={t('alerts.title')} className="flex flex-col gap-3">
      {compact ? null : <h2 className="text-lg font-bold">{t('alerts.title')}</h2>}
      <p className="text-sm text-muted">{t(compact ? 'alerts.introShort' : 'alerts.intro')}</p>
      {blocked ? (
        <AnnouncementBanner
          severity="warning"
          label={t('alerts.blockedLabel')}
          message={t(support === 'native_blocked' ? 'alerts.blockedNative' : 'alerts.blocked')}
          dismissLabel={t('alerts.dismiss')}
        />
      ) : null}
      {support === 'needs_home_screen' ? (
        <p role="status" className="text-sm">
          {t('alerts.homeScreen')}
        </p>
      ) : null}
      {support === 'unavailable' ? (
        <p role="status" className="text-sm">
          {t('alerts.unavailable')}
        </p>
      ) : null}
      {usable || on ? (
        <Switch
          label={t('alerts.device')}
          checked={on}
          disabled={step === 'working' || (!on && blocked)}
          error={step === 'failed' ? t('alerts.failed') : undefined}
          onChange={(event) => void toggle(event.target.checked)}
        />
      ) : null}
      {on && current ? (
        <>
          {ALERT_KINDS.map((kind) => (
            <Switch
              key={kind}
              label={t(`alerts.kind.${kind}`)}
              checked={current.types.includes(kind)}
              onChange={() => flip(kind)}
            />
          ))}
          <Select
            label={t('alerts.scope')}
            value={current.scope}
            onChange={(event) =>
              setPrefs.mutate({ ...current, scope: event.target.value as AlertScope })
            }
          >
            <option value="assigned_or_unassigned">{t('alerts.scopeMine')}</option>
            <option value="all">{t('alerts.scopeAll')}</option>
          </Select>
        </>
      ) : null}
    </section>
  );
}
