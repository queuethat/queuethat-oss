import { checkGuestText, type GuestText, type GuestTextProblem } from '@qm/domain';
import { Button, Checkbox, Input, PageHeader, Select, Skeleton, Tabs } from '@qm/ui';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import {
  GUEST_LOCALES,
  LOCALE_NAMES,
  MACHINE_TRANSLATED,
  type GuestLocale,
} from '../../../lib/locale.ts';
import { useCurrentLocation, useCurrentOrg } from '../../auth/current.ts';
import { canEditLocation } from '../location/api.ts';
import { loadWordingCatalog } from './catalog.ts';
import { useSaveWording, wordingQuery, type WordingScope, type WordingSettings } from './api.ts';

const PANEL_ID = 'wording-panel';
/** Rows shown at once; search narrows the rest. */
const PAGE = 40;

/**
 * "Guest wording" (#281): a business's own text for any guest string, per language, org-wide or
 * for one location, plus the languages the location's guest pages offer. A blank field keeps
 * the built-in text. Fields check placeholders as you type (checkGuestText); the database
 * refuses links, contact details and markup on save.
 */
export function GuestWordingPage() {
  const { t } = useTranslation('admin-wording');
  const org = useCurrentOrg();
  const { location } = useCurrentLocation();
  const query = useQuery({
    ...wordingQuery(org?.id ?? '', location?.id ?? ''),
    enabled: !!org && !!location,
  });
  return (
    <div className="flex flex-col gap-6">
      <PageHeader title={t('title')} description={t('intro')} />
      {query.data && org && location ? (
        <WordingForm
          key={`${org.id}:${location.id}`}
          orgId={org.id}
          locationId={location.id}
          locationName={location.name}
          saved={query.data}
          readOnly={!canEditLocation(org.role)}
        />
      ) : (
        <Skeleton label={t('loading')} className="h-64" />
      )}
    </div>
  );
}

const sample = (text: string) => text.replace(/\{\{\s*([A-Za-z_]\w*)[^}]*\}\}/g, '‹$1›');

function WordingForm({
  orgId,
  locationId,
  locationName,
  saved,
  readOnly,
}: {
  orgId: string;
  locationId: string;
  locationName: string;
  saved: WordingSettings;
  readOnly: boolean;
}) {
  const { t } = useTranslation('admin-wording');
  const save = useSaveWording(orgId, locationId);
  const [scope, setScope] = useState<WordingScope>('org');
  const [text, setText] = useState<Record<WordingScope, GuestText>>({
    org: saved.org,
    location: saved.location,
  });
  const [locales, setLocales] = useState<GuestLocale[]>(
    GUEST_LOCALES.filter((l) => !saved.locales || saved.locales.includes(l)),
  );
  const [lang, setLang] = useState<GuestLocale>('en');
  const [search, setSearch] = useState('');
  const catalog = useQuery({
    queryKey: ['admin', 'wording-catalog', lang],
    queryFn: () => loadWordingCatalog(lang),
    staleTime: Infinity,
  });
  useEffect(() => save.reset(), [scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = useMemo(() => text[scope][lang] ?? {}, [text, scope, lang]);
  const problems = useMemo(() => {
    const out: Record<string, GuestTextProblem> = {};
    for (const entry of catalog.data ?? []) {
      const value = current[entry.key] ?? '';
      const problem = value.trim() === '' ? null : checkGuestText(entry.base, value);
      if (problem) out[entry.key] = problem;
    }
    return out;
  }, [catalog.data, current]);
  const needle = search.trim().toLowerCase();
  const rows = (catalog.data ?? []).filter(
    (e) =>
      !needle ||
      [e.english, e.base, current[e.key] ?? ''].some((s) => s.toLowerCase().includes(needle)),
  );

  const setValue = (key: string, value: string) => {
    save.reset();
    setText((all) => ({
      ...all,
      [scope]: { ...all[scope], [lang]: { ...all[scope][lang], [key]: value } },
    }));
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (Object.keys(problems).length > 0 || locales.length === 0) return;
    save.mutate({
      scope,
      text: text[scope],
      locales: locales.length === GUEST_LOCALES.length ? null : locales,
    });
  };
  const problemText = (p: GuestTextProblem) =>
    p.kind === 'missing' || p.kind === 'unknown'
      ? t(`problem.${p.kind}`, { names: p.names.map((n) => `{{${n}}}`).join(', ') })
      : t(`problem.${p.kind}`);

  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <Tabs
        label={t('scope.label')}
        panelId={PANEL_ID}
        value={scope}
        onChange={(id) => setScope(id as WordingScope)}
        items={[
          { id: 'org', label: t('scope.org') },
          { id: 'location', label: t('scope.location') },
        ]}
      />
      <div id={PANEL_ID} role="tabpanel" className="flex flex-col gap-4">
        <p className="text-muted">{t(`scopeHint.${scope}`, { location: locationName })}</p>
        {scope === 'location' ? (
          <fieldset className="flex flex-col gap-2">
            <legend className="text-lg font-semibold">{t('languages.title')}</legend>
            <p className="text-muted">{t('languages.hint')}</p>
            {GUEST_LOCALES.map((code) => (
              <Checkbox
                key={code}
                label={LOCALE_NAMES[code]}
                hint={MACHINE_TRANSLATED.includes(code) ? t('languages.machine') : undefined}
                checked={locales.includes(code)}
                disabled={readOnly}
                onChange={(event) => {
                  save.reset();
                  setLocales((all) =>
                    GUEST_LOCALES.filter((l) =>
                      l === code ? event.target.checked : all.includes(l),
                    ),
                  );
                }}
              />
            ))}
            {locales.length === 0 ? (
              <p role="alert" className="text-danger">
                {t('languages.atLeastOne')}
              </p>
            ) : null}
          </fieldset>
        ) : null}
        <Select
          label={t('language')}
          value={lang}
          onChange={(event) => setLang(event.target.value as GuestLocale)}
        >
          {GUEST_LOCALES.map((code) => (
            <option key={code} value={code}>
              {LOCALE_NAMES[code]}
              {MACHINE_TRANSLATED.includes(code) ? ` (${t('languages.machine')})` : ''}
            </option>
          ))}
        </Select>
        <Input
          label={t('search')}
          hint={t('searchHint')}
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {catalog.data ? null : <Skeleton label={t('loading')} className="h-32" />}
        {catalog.data && rows.length === 0 ? <p>{t('none')}</p> : null}
        {rows.slice(0, PAGE).map((entry) => {
          const value = current[entry.key] ?? '';
          const inherited = scope === 'location' ? text.org[lang]?.[entry.key] : undefined;
          const problem = problems[entry.key];
          return (
            <div key={entry.key} className="flex flex-col gap-1">
              <Input
                label={entry.english}
                hint={inherited ? t('inherited', { text: inherited }) : entry.key}
                placeholder={inherited ?? entry.base}
                maxLength={300}
                disabled={readOnly}
                value={value}
                error={problem ? problemText(problem) : undefined}
                onChange={(event) => setValue(entry.key, event.target.value)}
                data-testid={`wording-${entry.key}`}
              />
              {value.trim() && !problem ? (
                <p className="text-muted text-sm" lang={lang}>
                  {t('preview', { text: sample(value) })}
                </p>
              ) : null}
            </div>
          );
        })}
        {rows.length > PAGE ? (
          <p className="text-muted">{t('shown', { shown: PAGE, total: rows.length })}</p>
        ) : null}
      </div>
      {save.isError ? (
        <p role="alert" className="text-danger">
          {t(
            `error.${save.error.message === 'guest_text_invalid' ? 'guest_text_invalid' : 'other'}`,
          )}
        </p>
      ) : null}
      {Object.keys(problems).length > 0 ? <p className="text-danger">{t('error.fix')}</p> : null}
      {save.isSuccess ? <p role="status">{t('saved')}</p> : null}
      {readOnly ? null : (
        <Button
          type="submit"
          className="self-end"
          loading={save.isPending}
          loadingLabel={t('saving')}
        >
          {t('save')}
        </Button>
      )}
    </form>
  );
}
