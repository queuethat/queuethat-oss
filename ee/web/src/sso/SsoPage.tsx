// SPDX-License-Identifier: LicenseRef-QueueThat-EE
import {
  Badge,
  Button,
  Card,
  ConfirmDestructive,
  Input,
  PageHeader,
  RadioGroup,
  Skeleton,
  Switch,
} from '@qm/ui';
import { useState, type FormEvent } from 'react';
import { useCurrentOrg } from '@app/features/auth/current.ts';
import { useTranslation } from '@app/lib/translation.tsx';
import {
  ssoRedirectUri,
  ssoStartUrl,
  useAddDomain,
  useDeleteSso,
  useRemoveDomain,
  useSetEnforced,
  useSaveSso,
  useSsoSettings,
  useVerifyDomain,
  type SsoConnection,
  type SsoSettings,
} from './api.ts';

const KNOWN = [
  'feature_not_in_plan',
  'permission_denied',
  'forbidden_role',
  'invalid_input',
  'domain_taken',
  'plan_limit_reached',
  'not_verified_yet',
  'not_tested',
  'sso_not_available',
  'rate_limited',
  'failed',
];
const errorKey = (e: Error | null) =>
  e ? (`errors.${KNOWN.includes(e.message) ? e.message : 'failed'}` as 'errors.failed') : null;

/** Single sign-on setup (#326): one OpenID Connect provider, the email domains it may sign in, who joins. */
export function SsoPage() {
  const { t } = useTranslation('sso');
  const org = useCurrentOrg();
  const settings = useSsoSettings(org?.id);
  if (!org || !settings.data) return <Skeleton label={t('loading')} rows={3} />;
  const owner = org.role === 'owner';
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6 pb-8">
      <PageHeader title={t('title')} description={owner ? t('intro') : t('readOnly')} />
      <Connection orgId={org.id} owner={owner} settings={settings.data} />
      <Domains orgId={org.id} owner={owner} settings={settings.data} />
      {settings.data.connection ? (
        <Enforcement orgId={org.id} owner={owner} settings={settings.data} />
      ) : null}
    </div>
  );
}

function Connection({
  orgId,
  owner,
  settings,
}: {
  orgId: string;
  owner: boolean;
  settings: SsoSettings;
}) {
  const { t } = useTranslation('sso');
  const c: SsoConnection | null = settings.connection;
  const save = useSaveSso(orgId);
  const remove = useDeleteSso(orgId);
  const [role, setRole] = useState<'staff' | 'manager'>(c?.default_role ?? 'staff');
  const [jit, setJit] = useState(c?.jit_enabled ?? true);
  const [trust, setTrust] = useState(c?.allow_unverified_email ?? false);
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    save.mutate({
      issuer: String(data.get('issuer') ?? '').trim(),
      clientId: String(data.get('clientId') ?? '').trim(),
      clientSecret: String(data.get('clientSecret') ?? ''),
      jitEnabled: jit,
      defaultRole: role,
      allowUnverifiedEmail: trust,
    });
  };
  const failure = errorKey(save.error ?? remove.error);
  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-lg font-semibold">{t('connection.title')}</h2>
      <div className="flex flex-col gap-1 text-sm">
        <span className="font-medium">{t('connection.redirect')}</span>
        <code className="break-all rounded-card bg-surface p-2" data-testid="sso-redirect">
          {ssoRedirectUri()}
        </code>
        <span className="text-muted">{t('connection.redirectHint')}</span>
      </div>
      <form className="flex flex-col gap-4" onSubmit={submit} key={c?.issuer ?? 'new'}>
        <Input
          label={t('connection.issuer')}
          hint={t('connection.issuerHint')}
          name="issuer"
          type="url"
          required
          defaultValue={c?.issuer ?? ''}
          disabled={!owner}
        />
        <Input
          label={t('connection.clientId')}
          name="clientId"
          required
          defaultValue={c?.client_id ?? ''}
          disabled={!owner}
          autoComplete="off"
        />
        <Input
          label={t('connection.clientSecret')}
          hint={c?.has_secret ? t('connection.secretSaved') : t('connection.secretHint')}
          name="clientSecret"
          type="password"
          required={!c}
          disabled={!owner}
          autoComplete="off"
        />
        <RadioGroup
          label={t('connection.role')}
          hint={t('connection.roleHint')}
          value={role}
          onChange={(v) => setRole(v as 'staff' | 'manager')}
          disabled={!owner}
          options={[
            { value: 'staff', label: t('connection.roleStaff') },
            { value: 'manager', label: t('connection.roleManager') },
          ]}
        />
        <Switch
          label={t('connection.jit')}
          hint={t('connection.jitHint')}
          checked={jit}
          onChange={(e) => setJit(e.target.checked)}
          disabled={!owner}
        />
        <Switch
          label={t('connection.trust')}
          hint={t('connection.trustHint')}
          checked={trust}
          onChange={(e) => setTrust(e.target.checked)}
          disabled={!owner}
        />
        <p role="alert" className="text-danger-strong font-medium empty:hidden">
          {failure ? t(failure) : null}
        </p>
        {owner ? (
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" loading={save.isPending} loadingLabel={t('saving')}>
              {t('connection.save')}
            </Button>
            {c ? (
              <ConfirmDestructive
                triggerLabel={t('connection.delete')}
                cancelLabel={t('cancel')}
                title={t('connection.deleteTitle')}
                description={t('connection.deleteBody')}
                confirmLabel={t('connection.delete')}
                onConfirm={() => remove.mutate()}
              />
            ) : null}
          </div>
        ) : null}
      </form>
      {c ? (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4">
          <Badge tone={c.tested_at ? 'success' : 'warning'}>
            {c.tested_at ? t('test.done') : t('test.pending')}
          </Badge>
          <Button
            variant="secondary"
            onClick={() => window.location.assign(ssoStartUrl({ orgId }))}
            disabled={!settings.domains.some((d) => d.verified)}
          >
            {t('test.button')}
          </Button>
          <p className="basis-full text-sm text-muted">{t('test.hint')}</p>
        </div>
      ) : null}
    </Card>
  );
}

function Domains({
  orgId,
  owner,
  settings,
}: {
  orgId: string;
  owner: boolean;
  settings: SsoSettings;
}) {
  const { t } = useTranslation('sso');
  const add = useAddDomain(orgId);
  const verify = useVerifyDomain(orgId);
  const remove = useRemoveDomain(orgId);
  const failure = errorKey(add.error ?? verify.error ?? remove.error);
  const [domain, setDomain] = useState('');
  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-lg font-semibold">{t('domains.title')}</h2>
      <p className="text-muted">{t('domains.intro')}</p>
      {settings.domains.length === 0 ? <p>{t('domains.empty')}</p> : null}
      <ul className="flex flex-col divide-y divide-border">
        {settings.domains.map((d) => (
          <li key={d.domain} className="flex flex-col gap-2 py-3" data-testid="sso-domain">
            <div className="flex flex-wrap items-center gap-3">
              <span className="font-semibold">{d.domain}</span>
              <Badge tone={d.verified ? 'success' : 'warning'}>
                {d.verified ? t('domains.verified') : t('domains.unverified')}
              </Badge>
            </div>
            {d.verified ? null : (
              <div className="flex flex-col gap-1 text-sm">
                <span>{t('domains.record')}</span>
                <code className="break-all rounded-card bg-surface p-2">
                  {d.txt_name} TXT {d.txt_value}
                </code>
              </div>
            )}
            {owner ? (
              <div className="flex flex-wrap gap-2">
                {d.verified ? null : (
                  <Button
                    variant="secondary"
                    loading={verify.isPending && verify.variables === d.domain}
                    loadingLabel={t('domains.checking')}
                    onClick={() => verify.mutate(d.domain)}
                  >
                    {t('domains.check')}
                  </Button>
                )}
                <ConfirmDestructive
                  triggerLabel={t('domains.remove')}
                  cancelLabel={t('cancel')}
                  title={t('domains.removeTitle', { domain: d.domain })}
                  description={t('domains.removeBody')}
                  confirmLabel={t('domains.remove')}
                  onConfirm={() => remove.mutate(d.domain)}
                />
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      {owner ? (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            add.mutate(domain.trim(), { onSuccess: () => setDomain('') });
          }}
        >
          <Input
            label={t('domains.add')}
            name="domain"
            value={domain}
            onChange={(e) => setDomain(e.target.value)}
            placeholder={t('domains.placeholder')}
            required
            autoComplete="off"
          />
          <Button type="submit" loading={add.isPending} loadingLabel={t('saving')}>
            {t('domains.addButton')}
          </Button>
        </form>
      ) : null}
      <p role="alert" className="text-danger-strong font-medium empty:hidden">
        {failure ? t(failure) : null}
      </p>
    </Card>
  );
}

function Enforcement({
  orgId,
  owner,
  settings,
}: {
  orgId: string;
  owner: boolean;
  settings: SsoSettings;
}) {
  const { t } = useTranslation('sso');
  const set = useSetEnforced(orgId);
  const c = settings.connection;
  if (!c) return null;
  const ready = Boolean(c.tested_at) && settings.domains.some((d) => d.verified);
  const err = errorKey(set.error);
  return (
    <Card className="flex flex-col gap-4 p-5">
      <h2 className="text-lg font-semibold">{t('enforce.title')}</h2>
      <Switch
        label={t('enforce.label')}
        hint={ready || c.enforced ? t('enforce.hint') : t('enforce.notReady')}
        checked={c.enforced}
        onChange={(e) => set.mutate(e.target.checked)}
        disabled={!owner || set.isPending || (!c.enforced && !ready)}
      />
      <p className="text-sm text-muted">{t('enforce.owners')}</p>
      {err ? (
        <p role="alert" className="text-sm text-danger">
          {t(err)}
        </p>
      ) : null}
    </Card>
  );
}
