import { Checkbox, Input } from '@qm/ui';
import type { TFunction } from 'i18next';
import { useTranslation } from '../../../lib/translation.tsx';
import { ExtensionSlot } from '../../../extensions/ExtensionSlot.tsx';
import type { CatalogEntry } from '../catalog/api.ts';
import type { ProviderSetup } from '../templates.tsx';

/** Most personal lines one setup makes; the database refuses more. */
export const MAX_PROVIDERS = 20;

type T = TFunction<'onboarding'>;

/** "Doctor 2": the example a blank name field shows. It is never saved as a name. */
export function providerExample(t: T, noun: string, n: number): string {
  return t('providers.defaultName', {
    noun: noun.charAt(0).toLocaleUpperCase() + noun.slice(1),
    n,
  });
}

/**
 * The setup a provider template starts with: one line with no name yet. A line only exists once
 * the owner has named it, so an unnamed "Barber 3" can never reach the guest join page.
 */
export function defaultProviders(providers: NonNullable<CatalogEntry['providers']>): ProviderSetup {
  return { names: [''], pool: providers.pool };
}

/** True when every line has a name; the setup is refused until it does. */
export function allNamed(setup: ProviderSetup): boolean {
  return setup.names.length > 0 && setup.names.every((n) => n.trim() !== '');
}

/**
 * Most personal lines that fit a plan's queue limit: the limit minus the shared "Anyone available"
 * line when it is on, and never fewer than one. No limit means the usual maximum.
 */
export function maxPeople(limit: number | null | undefined, pool: boolean): number {
  if (limit == null) return MAX_PROVIDERS;
  return Math.min(MAX_PROVIDERS, Math.max(1, limit - (pool ? 1 : 0)));
}

/** Fewest lines a plan needs to offer the shared line: two people to share it, plus itself. */
export const MIN_LINES_FOR_POOL = 3;

/**
 * True when the shared "Anyone available" line is offered: one more line still fits `limit` beside
 * `people` personal lines, and the plan has room for two people to share it. Under a 2-line plan
 * the two lines go to people, never to a pool over one person.
 */
export function poolFits(limit: number | null | undefined, people: number): boolean {
  return limit == null || (limit >= MIN_LINES_FOR_POOL && people + 1 <= limit);
}

/** The setup cut down to fit `limit` lines in all: the shared line goes first, then the last names. */
export function fitToLimit(setup: ProviderSetup, limit: number | null | undefined): ProviderSetup {
  if (limit == null) return setup;
  const pool = setup.pool && poolFits(limit, setup.names.length);
  return { ...setup, pool, names: setup.names.slice(0, maxPeople(limit, pool)) };
}

/** Resizes the list to `count`, keeping the names already typed; new lines start unnamed. */
export function resize(setup: ProviderSetup, count: number): ProviderSetup {
  const n = Math.min(Math.max(Math.trunc(count) || 1, 1), MAX_PROVIDERS);
  return { ...setup, names: Array.from({ length: n }, (_, i) => setup.names[i] ?? '') };
}

/**
 * "How many doctors?" (T4, #1298): the count, a name for each personal line, and the optional
 * "Anyone available" line. Applying makes them all, with the template's services and form, at once.
 */
export function ProviderFields({
  noun,
  value,
  onChange,
  limit = null,
}: {
  /** What one provider is called, from the template: "doctor". */
  noun: string;
  value: ProviderSetup;
  onChange: (next: ProviderSetup) => void;
  /** Queues the plan allows at one location, when known; the count and the shared line fit it. */
  limit?: number | null;
}) {
  const { t } = useTranslation('onboarding');
  return (
    <fieldset className="flex flex-col gap-3">
      <legend className="font-semibold">{t('providers.heading', { noun })}</legend>
      <Input
        label={t('providers.count', { noun })}
        hint={t('providers.countHint')}
        type="number"
        inputMode="numeric"
        min={1}
        max={maxPeople(limit, false)}
        value={String(value.names.length)}
        onChange={(e) =>
          onChange(
            fitToLimit(
              resize(value, Math.min(Number(e.target.value), maxPeople(limit, false))),
              limit,
            ),
          )
        }
      />
      {limit != null ? (
        <ExtensionSlot name="feature.gated" props={{ feature: 'queues', limit }}>
          <p role="status" className="text-sm">
            {t('providers.limitNote', { count: limit })}
          </p>
        </ExtensionSlot>
      ) : null}
      {value.names.map((name, i) => (
        <Input
          key={i}
          label={t('providers.name', { noun, n: i + 1 })}
          required
          maxLength={80}
          placeholder={providerExample(t, noun, i + 1)}
          value={name}
          onChange={(e) =>
            onChange({ ...value, names: value.names.map((x, j) => (j === i ? e.target.value : x)) })
          }
        />
      ))}
      <Checkbox
        label={t('providers.pool')}
        hint={t('providers.poolHint', { noun })}
        checked={value.pool}
        disabled={!value.pool && !poolFits(limit, value.names.length)}
        onChange={(e) => onChange({ ...value, pool: e.target.checked })}
      />
      {limit != null && !value.pool && !poolFits(limit, value.names.length) ? (
        <ExtensionSlot name="feature.gated" props={{ feature: 'queues', limit }}>
          <p role="status" className="text-sm">
            {t('providers.poolLocked', { count: limit })}
          </p>
        </ExtensionSlot>
      ) : null}
    </fieldset>
  );
}
