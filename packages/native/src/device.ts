import type { ImpactStyle, NotificationType } from '@capacitor/haptics';
import { plugins } from './plugins.ts';

/** Light on call and done, warning on an error, as the design asks. */
export async function haptic(kind: 'light' | 'warning'): Promise<void> {
  const p = plugins();
  if (!p) return;
  const { plugin } = await p.haptics();
  if (kind === 'light') await plugin.impact({ style: 'LIGHT' as ImpactStyle });
  else await plugin.notification({ type: 'WARNING' as NotificationType });
}

/** The icon badge: guests waiting at the staff member's location. Zero clears it. */
export async function setBadge(count: number): Promise<void> {
  const p = plugins();
  if (!p) return;
  const { plugin } = await p.badge();
  if (count > 0) await plugin.set({ count });
  else await plugin.clear();
}

/** Keeps the screen on while a counter is being run. */
export async function keepAwake(on: boolean): Promise<void> {
  const p = plugins();
  if (!p) return;
  const { plugin } = await p.keepAwake();
  await (on ? plugin.keepAwake() : plugin.allowSleep());
}
