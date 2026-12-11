import { Input, Select, StatusPill, type VisitStatus } from '@qm/ui';
import { STATUS_LABEL_MAX, isValidStatusLabel, resolveStatusLabel } from '@qm/domain';
import { useState } from 'react';
import { useTranslation } from '../../../lib/translation.tsx';
import de from '../../../locales/de/guest-status.json';
import en from '../../../locales/en/guest-status.json';
import es from '../../../locales/es/guest-status.json';
import fr from '../../../locales/fr/guest-status.json';
import type { LocationSettings } from './api.ts';

/** The visit states a business can rename, in the order a visit moves through them. */
export const LABELLED_STATES = [
  'expected',
  'waiting',
  'called',
  'serving',
  'served',
  'no_show',
  'cancelled',
  'removed',
  'expired',
  'dropped_off',
  'in_progress',
  'ready',
] as const satisfies readonly VisitStatus[];

const LANGUAGES = ['en', 'es', 'de', 'fr'] as const;
const DEFAULTS: Record<string, Record<string, string>> = {
  en: en.status.state,
  es: es.status.state,
  de: de.status.state,
  fr: fr.status.state,
};

/** Drops blank entries and states left with none, so "clear the field" restores the default. */
export function cleanLabels(labels: LocationSettings['statusLabels']) {
  const out: LocationSettings['statusLabels'] = {};
  for (const [state, byLang] of Object.entries(labels)) {
    const kept = Object.fromEntries(
      Object.entries(byLang).filter(([, text]) => text.trim() !== ''),
    );
    if (Object.keys(kept).length > 0) out[state] = kept;
  }
  return out;
}

/**
 * "What guests see" (#273): the location's own word for each visit state, per language. The
 * state machine does not change; only the text on status pages, the waiting-room screen and
 * {{status_label}} in messages. A blank field keeps the default shown as its placeholder.
 */
export function StatusLabelsSettings({
  value,
  readOnly,
  onChange,
}: {
  value: Pick<LocationSettings, 'statusLabels'>;
  readOnly: boolean;
  onChange: (next: Pick<LocationSettings, 'statusLabels'>) => void;
}) {
  const { t } = useTranslation('admin');
  const [lang, setLang] = useState<(typeof LANGUAGES)[number]>('en');
  const set = (state: string, text: string) =>
    onChange({
      statusLabels: {
        ...value.statusLabels,
        [state]: { ...value.statusLabels[state], [lang]: text },
      },
    });

  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="text-lg font-semibold">{t('location.statusLabels.title')}</legend>
      <p className="text-muted">{t('location.statusLabels.hint')}</p>
      <Select
        label={t('location.statusLabels.language')}
        value={lang}
        onChange={(event) => setLang(event.target.value as (typeof LANGUAGES)[number])}
      >
        {LANGUAGES.map((code) => (
          <option key={code} value={code}>
            {t(`location.statusLabels.lang.${code}`)}
          </option>
        ))}
      </Select>
      {LABELLED_STATES.map((state) => {
        const fallback = DEFAULTS[lang]![state] ?? state;
        const text = value.statusLabels[state]?.[lang] ?? '';
        return (
          <div key={state} className="flex flex-wrap items-end gap-3">
            <Input
              label={t(`location.statusLabels.state.${state}`)}
              placeholder={fallback}
              maxLength={STATUS_LABEL_MAX}
              disabled={readOnly}
              value={text}
              error={
                text.trim() !== '' && !isValidStatusLabel(text)
                  ? t('location.statusLabels.invalid')
                  : undefined
              }
              onChange={(event) => set(state, event.target.value)}
              data-testid={`status-label-${state}`}
            />
            <StatusPill status={state}>
              {resolveStatusLabel(value.statusLabels, state, lang, fallback)}
            </StatusPill>
          </div>
        );
      })}
    </fieldset>
  );
}
