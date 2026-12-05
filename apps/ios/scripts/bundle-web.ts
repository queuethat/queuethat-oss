// Builds apps/web into www/ for the iOS shell, with build-time VITE_* config and no /config.js.
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { apiOrigin, nativeCsp, nativeIndexHtml } from './native-html.ts';

const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as {
  version: string;
};

const www = fileURLToPath(new URL('../www/', import.meta.url));
apiOrigin(process.env);

execFileSync(
  'pnpm',
  ['--filter', '@qm/web', 'exec', 'vite', 'build', '--outDir', www, '--emptyOutDir'],
  { stdio: 'inherit', env: { ...process.env, VITE_NATIVE_VERSION: version } },
);

const index = `${www}index.html`;
writeFileSync(index, nativeIndexHtml(readFileSync(index, 'utf8'), nativeCsp(process.env)));
for (const file of readdirSync(www, { recursive: true, encoding: 'utf8' })) {
  if (file.endsWith('.map') || file === 'config.js' || file === '_headers') rmSync(`${www}${file}`);
}
console.log(`iOS bundle ${version} ready in ${www} for ${apiOrigin(process.env).origin}`);
