import { installedExtensions } from '../extensions/index.ts';
import type { AppShell } from '../extensions/types.ts';

/** The host app embedding this build, or undefined in a browser. */
export function appShell(): AppShell | undefined {
  return installedExtensions().appShell;
}

/** True inside a host app. */
export function isEmbedded(): boolean {
  return appShell() !== undefined;
}
