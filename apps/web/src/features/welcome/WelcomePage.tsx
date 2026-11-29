import { Button, Card, Input, PageHeader, Select, Skeleton } from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { useState, type FormEvent } from 'react';
import { useAlertSound } from '../../lib/sound.ts';
import { useTranslation } from '../../lib/translation.tsx';
import { canManageQueues } from '../admin/queues/api.ts';
import { authErrorCode, useSession } from '../auth/api.ts';
import { useCurrentLocation, useCurrentOrg } from '../auth/current.ts';
import { countersQuery, useConsoleQueues } from '../console/api.ts';
import { chooseCounter, useMyCounter } from '../console/counter.ts';
import { markWelcomeDone } from './done.ts';
import { useMyMembership, useSetFirstPassword, useSetMyName } from './api.ts';

/**
 * `/staff/welcome`: where an invited teammate lands. Step 1 asks for a name (what the team sees in
 * lists and reports) and offers a password; step 2 says where they work, picks this device's
 * counter, turns on sound and walks through Call next, Start and Done. Managers and admins also
 * get pointers to hours, team and screens. Every part can be skipped, and Help reopens it.
 */
export function WelcomePage() {
  const { t } = useTranslation('welcome');
  const navigate = useNavigate();
  const userId = useSession().data?.user.id;
  const org = useCurrentOrg();
  const [step, setStep] = useState<'you' | 'start'>('you');

  function leave() {
    if (userId) markWelcomeDone(userId);
    void navigate({ to: '/staff', replace: true });
  }

  return (
    <div className="mx-auto flex max-w-2xl flex-col gap-6 pb-8">
      <PageHeader
        title={t(step === 'you' ? 'you.title' : 'start.title')}
        description={t('step', { current: step === 'you' ? 1 : 2, total: 2 })}
      />
      {!org ? (
        <Skeleton label={t('loading')} rows={2} />
      ) : step === 'you' ? (
        <YouStep orgId={org.id} onNext={() => setStep('start')} onSkip={leave} />
      ) : (
        <StartStep role={org.role} onDone={leave} />
      )}
    </div>
  );
}

function YouStep({
  orgId,
  onNext,
  onSkip,
}: {
  orgId: string;
  onNext: () => void;
  onSkip: () => void;
}) {
  const { t } = useTranslation('welcome');
  const { t: ta } = useTranslation('auth');
  const mine = useMyMembership(orgId);
  const setName = useSetMyName(orgId);
  const setPassword = useSetFirstPassword();
  const [name, setNameText] = useState<string | null>(null);
  const [password, setPasswordText] = useState('');
  const shown = name ?? mine.data?.displayName ?? '';
  const failed = setName.error?.message === 'invalid_input' ? t('you.nameInvalid') : null;
  const passwordFailed = setPassword.error
    ? ta(`errors.${authErrorCode(setPassword.error)}` as 'errors.weak_password')
    : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!shown.trim()) return;
    try {
      if (shown.trim() !== (mine.data?.displayName ?? '')) await setName.mutateAsync(shown);
      if (password) await setPassword.mutateAsync(password);
    } catch {
      return; // the field that failed shows its own message
    }
    onNext();
  }

  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => void submit(e)}>
      <p>{t('you.intro')}</p>
      <Input
        label={t('you.name')}
        autoComplete="name"
        maxLength={80}
        required
        value={shown}
        error={failed ?? undefined}
        onChange={(e) => setNameText(e.target.value)}
      />
      <Input
        label={t('you.password')}
        hint={t('you.passwordHint')}
        type="password"
        autoComplete="new-password"
        value={password}
        error={passwordFailed ?? undefined}
        onChange={(e) => setPasswordText(e.target.value)}
      />
      <div className="flex flex-wrap gap-3">
        <Button
          type="submit"
          disabled={!shown.trim()}
          loading={setName.isPending || setPassword.isPending}
          loadingLabel={t('you.saving')}
        >
          {t('you.next')}
        </Button>
        <Button variant="secondary" onClick={onSkip}>
          {t('skip')}
        </Button>
      </div>
    </form>
  );
}

function StartStep({ role, onDone }: { role: string; onDone: () => void }) {
  const { t } = useTranslation('welcome');
  const { location } = useCurrentLocation();
  const queues = useConsoleQueues(location?.id);
  const counters = useQuery({ ...countersQuery(location?.id ?? ''), enabled: !!location });
  const myCounter = useMyCounter(location?.id, counters.data ?? []);
  const sound = useAlertSound();
  const manager = canManageQueues(role);
  if (!location) return <Skeleton label={t('loading')} rows={2} />;

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <h2 className="text-lg font-semibold">{t('start.where')}</h2>
        <p>{t('start.at', { location: location.name })}</p>
        {queues.data?.length ? (
          <ul className="mt-2 list-disc pl-5">
            {queues.data.map((q) => (
              <li key={q.id}>{q.name}</li>
            ))}
          </ul>
        ) : null}
      </Card>
      {counters.data?.length ? (
        <Card>
          <Select
            label={t('start.counter')}
            hint={t('start.counterHint')}
            value={myCounter ?? ''}
            onChange={(e) => chooseCounter(location.id, e.target.value)}
          >
            {myCounter ? null : (
              <option value="" disabled>
                {t('start.counterPick')}
              </option>
            )}
            {counters.data.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label}
              </option>
            ))}
          </Select>
        </Card>
      ) : null}
      {sound.supported ? (
        <Card className="flex flex-wrap items-center justify-between gap-3">
          <p>{t('start.sound')}</p>
          <Button variant="secondary" onClick={sound.enable} disabled={sound.enabled}>
            {sound.enabled ? t('start.soundOn') : t('start.soundTurnOn')}
          </Button>
        </Card>
      ) : null}
      <Card>
        <h2 className="text-lg font-semibold">{t('tour.title')}</h2>
        <ol className="mt-2 list-decimal pl-5">
          <li>{t('tour.callNext')}</li>
          <li>{t('tour.start')}</li>
          <li>{t('tour.done')}</li>
        </ol>
      </Card>
      {manager ? (
        <Card>
          <h2 className="text-lg font-semibold">{t('manager.title')}</h2>
          <ul className="mt-2 flex flex-col gap-1">
            <li>
              <Link
                to="/admin/location/hours"
                className="inline-flex min-h-target items-center font-medium underline"
              >
                {t('manager.hours')}
              </Link>
            </li>
            <li>
              <Link
                to="/admin/team"
                className="inline-flex min-h-target items-center font-medium underline"
              >
                {t('manager.team')}
              </Link>
            </li>
            <li>
              <Link
                to="/admin/signage"
                className="inline-flex min-h-target items-center font-medium underline"
              >
                {t('manager.screens')}
              </Link>
            </li>
          </ul>
        </Card>
      ) : null}
      <div className="flex flex-wrap gap-3">
        <Button onClick={onDone}>{t('start.open')}</Button>
      </div>
      <p className="text-muted">{t('start.help')}</p>
    </div>
  );
}
