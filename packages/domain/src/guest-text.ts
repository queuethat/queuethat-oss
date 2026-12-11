/**
 * A business's own wording for guest pages (#281). Guest pages render built-in strings; a business
 * may replace any of them per language. The database stores and validates the text (shape, plain
 * text, link and phone rules) and merges org-wide and per-location maps; this module owns the one
 * rule the database cannot check, because only the app holds the built-in strings: an override
 * must keep the placeholders of the string it replaces, and may add none.
 */

/** language -> "namespace:key" -> text. Same shape as `guest_text` in the guest payloads. */
export type GuestText = Record<string, Record<string, string>>;

/** Longest override, in characters; the database refuses longer. */
export const GUEST_TEXT_MAX = 300;

/** Namespaces whose strings a business may replace; the database refuses keys outside them. */
export const GUEST_TEXT_NAMESPACES = [
  'guest',
  'guest-join',
  'guest-status',
  'kiosk',
  'display',
] as const;

const PLACEHOLDER = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*(?:,\s*number\s*)?\}\}/g;

/** The placeholder names in `text`, sorted, each once: `{{count, number}} of {{total}}` gives count, total. */
export function placeholders(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))].sort();
}

/** Why an override can't replace `base`, or null when it can. */
export type GuestTextProblem =
  | { kind: 'empty' }
  | { kind: 'too_long' }
  | { kind: 'markup' }
  | { kind: 'missing'; names: string[] }
  | { kind: 'unknown'; names: string[] };

/**
 * Whether `text` may stand in for the built-in string `base`: not blank, at most GUEST_TEXT_MAX
 * characters, and with exactly the placeholders `base` has (so `{{count}} ahead` can't lose the
 * count, and no override can pull in a value its string is not given).
 */
export function checkGuestText(base: string, text: string): GuestTextProblem | null {
  if (!text.trim()) return { kind: 'empty' };
  if (text.length > GUEST_TEXT_MAX) return { kind: 'too_long' };
  // Plain text: no markup, and braces only as the placeholders counted below (the renderer fills
  // any {{name, format}}, so a stray form must not slip a value past the placeholder count).
  if (/[<>]/.test(text) || /[{}]/.test(text.replace(PLACEHOLDER, ''))) return { kind: 'markup' };
  const want = placeholders(base);
  const have = placeholders(text);
  const missing = want.filter((n) => !have.includes(n));
  if (missing.length) return { kind: 'missing', names: missing };
  const unknown = have.filter((n) => !want.includes(n));
  if (unknown.length) return { kind: 'unknown', names: unknown };
  return null;
}

/**
 * The overrides of one language as namespace -> key -> text, in objects with no prototype so a
 * key can never reach Object.prototype. Malformed entries are dropped.
 */
export function guestTextFor(text: GuestText | null | undefined, language: string) {
  const out: Record<string, Record<string, string>> = Object.create(null);
  const map = text?.[language];
  if (!map || typeof map !== 'object') return out;
  for (const [full, value] of Object.entries(map)) {
    const colon = full.indexOf(':');
    if (colon <= 0 || typeof value !== 'string') continue;
    const ns = full.slice(0, colon);
    // Only guest namespaces: a payload can never reword staff or admin text.
    if (!(GUEST_TEXT_NAMESPACES as readonly string[]).includes(ns)) continue;
    (out[ns] ??= Object.create(null) as Record<string, string>)[full.slice(colon + 1)] = value;
  }
  return out;
}
