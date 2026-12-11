/**
 * Per-location labels for visit states (#273). The state machine is fixed; a location may rename
 * what each state is called, per language. Labels are display text only: nothing here decides
 * what a state means, and every surface that shows a state name resolves it through this module.
 */

/** A location's overrides: visit state -> language -> label. Same shape as `app.locations.status_labels`. */
export type StatusLabels = Record<string, Record<string, string>>;

/** Languages a label can be written in; the database accepts the same five. */
export const STATUS_LABEL_LANGUAGES = ['en', 'es', 'fr', 'de', 'pt'] as const;

/** Longest label, in characters. */
export const STATUS_LABEL_MAX = 40;

/**
 * The label to show for `state` in `language`: the location's override for exactly that language,
 * else `fallback` (the app's own translated default). An override written in another language is
 * never shown, so a Spanish guest never sees English words because the owner only typed English.
 * Mirrors `private.status_label` in the database, which resolves the same way for messages.
 */
export function resolveStatusLabel(
  labels: unknown,
  state: string,
  language: string,
  fallback: string,
): string {
  if (typeof labels !== 'object' || labels === null) return fallback;
  const forState = (labels as StatusLabels)[state];
  if (typeof forState !== 'object' || forState === null) return fallback;
  const code = language.split('-')[0]!.toLowerCase();
  const label = forState[code];
  return typeof label === 'string' && label.trim() !== '' ? label.trim() : fallback;
}

/** True when `text` is a label the database accepts: 1-40 characters, no braces, brackets, angle brackets or control characters. */
export function isValidStatusLabel(text: string): boolean {
  const t = text.trim();
  // eslint-disable-next-line no-control-regex
  return t.length >= 1 && t.length <= STATUS_LABEL_MAX && !/[{}[\]<>\u0000-\u001f\u007f]/.test(t);
}
