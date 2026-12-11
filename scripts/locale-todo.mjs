// Keeps a guest language's files in step with English (#281).
//
//   node scripts/locale-todo.mjs <lng>                 what <lng> lacks, as {file: {key: English}}
//   node scripts/locale-todo.mjs <lng> --apply <json>  writes translated {file: {key: text}} into
//                                                      <lng>'s files and drops keys English no longer has
//
// The guest files are those every guest language has (the Spanish set). Plural keys are listed by
// their English forms; a translation adds the forms its language needs (key_few, key_many, ...).
// scripts/check-locales.mjs then fails CI on any key still missing or unknown.
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = 'apps/web/src/locales';
const PLURAL = /_(zero|one|two|few|many|other)$/;

/** Flattens to dotted keys, plural suffixes kept. */
export function flat(tree, prefix = '', out = {}) {
  for (const [key, value] of Object.entries(tree)) {
    const path = prefix + key;
    if (value && typeof value === 'object' && !Array.isArray(value)) flat(value, `${path}.`, out);
    else out[path] = value;
  }
  return out;
}

/** Sets a dotted key in a nested object. */
function put(tree, path, value) {
  const parts = path.split('.');
  let node = tree;
  for (const part of parts.slice(0, -1)) node = node[part] ??= {};
  node[parts.at(-1)] = value;
}

const base = (key) => key.replace(PLURAL, '');

/** English keys the translation lacks (by base key, so any plural form counts), and keys only it has. */
export function todo(en, other) {
  const have = new Set(Object.keys(flat(other)).map(base));
  const want = new Set(Object.keys(flat(en)).map(base));
  const missing = Object.fromEntries(Object.entries(flat(en)).filter(([k]) => !have.has(base(k))));
  const unknown = Object.keys(flat(other)).filter((k) => !want.has(base(k)));
  return { missing, unknown };
}

/** The translation with `texts` added and keys English no longer has removed. */
export function apply(en, other, texts) {
  const want = new Set(Object.keys(flat(en)).map(base));
  const out = {};
  for (const [k, v] of Object.entries({ ...flat(other), ...texts }))
    if (want.has(base(k))) put(out, k, v);
  return out;
}

const englishOf = (file) => {
  const path = join(ROOT, 'en', file);
  return existsSync(path)
    ? JSON.parse(readFileSync(path, 'utf8'))
    : JSON.parse(readFileSync(join(ROOT, 'es', file), 'utf8'));
};

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [lng, flag, input] = process.argv.slice(2);
  if (!lng) throw new Error('usage: locale-todo.mjs <lng> [--apply <json>]');
  const files = readdirSync(join(ROOT, 'es')).filter((f) => f.endsWith('.json'));
  const read = (file) => {
    const path = join(ROOT, lng, file);
    return existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : {};
  };
  if (flag === '--apply') {
    const texts = JSON.parse(readFileSync(input, 'utf8'));
    mkdirSync(join(ROOT, lng), { recursive: true });
    for (const file of files) {
      const next = apply(englishOf(file), read(file), texts[file] ?? {});
      writeFileSync(join(ROOT, lng, file), `${JSON.stringify(next, null, 2)}\n`);
    }
  } else {
    const report = {};
    for (const file of files) {
      const { missing, unknown } = todo(englishOf(file), read(file));
      if (Object.keys(missing).length) report[file] = missing;
      if (unknown.length) console.error(`${lng}/${file}: unknown ${unknown.join(', ')}`);
    }
    console.log(JSON.stringify(report, null, 2));
  }
}
