import { GUEST_TEXT_NAMESPACES } from '@qm/domain';

/** One string a business may reword: its full key, English text and the language's built-in text. */
export interface WordingEntry {
  /** `namespace:path.to.key`, as stored in guest_text. */
  key: string;
  english: string;
  /** The built-in text in the language being edited (English where it has none). */
  base: string;
}

type Tree = Record<string, unknown>;

// Guest strings of every language, loaded when the editor opens.
const bundles = import.meta.glob<{ default: Tree }>([
  '../../../locales/*/guest.json',
  '../../../locales/*/guest-join.json',
  '../../../locales/*/guest-status.json',
  '../../../locales/*/kiosk.json',
  '../../../locales/*/display.json',
]);

const PLURAL = /_(zero|one|two|few|many|other)$/;

/**
 * Flattens a bundle to `path -> text`. Strings that vary with a count (plural forms) are left
 * out: one sentence can't fit every form a language has, so they keep the built-in wording.
 */
export function flatten(tree: Tree, prefix = '', out: Record<string, string> = {}) {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') {
      if (!PLURAL.test(key)) out[path] = value;
    } else if (value && typeof value === 'object' && !Array.isArray(value))
      flatten(value as Tree, path, out);
  }
  return out;
}

async function load(lng: string, ns: string): Promise<Record<string, string>> {
  const loader = bundles[`../../../locales/${lng}/${ns}.json`];
  return loader ? flatten((await loader()).default) : {};
}

/** Every string a business may reword in `language`, in bundle order. */
export async function loadWordingCatalog(language: string): Promise<WordingEntry[]> {
  const entries: WordingEntry[] = [];
  for (const ns of GUEST_TEXT_NAMESPACES) {
    const [english, own] = await Promise.all([load('en', ns), load(language, ns)]);
    for (const [path, text] of Object.entries(english))
      entries.push({ key: `${ns}:${path}`, english: text, base: own[path] ?? text });
  }
  return entries;
}
