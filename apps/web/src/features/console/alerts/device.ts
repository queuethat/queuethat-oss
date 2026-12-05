import { pushSupport, subscribeToPush, type PushSupport } from '../../guest/push.ts';
import { isNative } from '../../../lib/platform.ts';
import { supabase } from '../../../lib/supabase.ts';

/**
 * What the native shell offers for staff alerts. The shell (S2) puts an object with this shape on
 * `globalThis.QueueThatNative`; until then it is absent and this device cannot receive alerts there.
 */
export interface NativeBridge {
  /** Asks for notification permission and returns the APNs device token (hex), or null when refused. */
  pushToken(): Promise<string | null>;
  /** The current permission, without asking. */
  pushPermission(): Promise<'granted' | 'denied' | 'prompt'>;
}

export const nativeBridge = (): NativeBridge | undefined =>
  (globalThis as { QueueThatNative?: NativeBridge }).QueueThatNative;

/** What this device can do for staff alerts. */
export type AlertSupport = PushSupport | 'native' | 'native_blocked';

export async function alertSupport(): Promise<AlertSupport> {
  if (isNative()) {
    const bridge = nativeBridge();
    if (!bridge) return 'unavailable';
    return (await bridge.pushPermission()) === 'denied' ? 'native_blocked' : 'native';
  }
  return pushSupport();
}

const KEY = 'qm.staff.alerts.device';

interface Stored {
  platform: 'web' | 'ios';
  key: string;
}

const stored = (): Stored | null => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? 'null') as Stored | null;
  } catch {
    return null;
  }
};

/** True when this device registered itself for alerts and has not turned them off. */
export const isRegisteredHere = (): boolean => stored() !== null;

/**
 * Turns alerts on for this device: asks the browser (or the app) for permission, then registers it
 * through api.register_staff_device. Must run from a tap. Rejects with Error('denied') when
 * permission is refused, and with the errors of subscribeToPush (timeout, no_worker).
 */
export async function registerThisDevice(orgId: string, locationId?: string): Promise<void> {
  if (isNative()) {
    const token = await nativeBridge()?.pushToken();
    if (!token) throw new Error('denied');
    const { error } = await supabase.rpc('register_staff_device', {
      p_org_id: orgId,
      p_platform: 'ios',
      p_token: token,
      p_location_id: locationId,
    });
    if (error) throw error;
    localStorage.setItem(KEY, JSON.stringify({ platform: 'ios', key: token } satisfies Stored));
    return;
  }
  const keys = await subscribeToPush();
  const { error } = await supabase.rpc('register_staff_device', {
    p_org_id: orgId,
    p_platform: 'web',
    p_endpoint: keys.endpoint,
    p_p256dh: keys.p256dh,
    p_auth: keys.auth,
    p_location_id: locationId,
  });
  if (error) throw error;
  localStorage.setItem(
    KEY,
    JSON.stringify({ platform: 'web', key: keys.endpoint } satisfies Stored),
  );
}

/** Turns alerts off for this device. Safe to call when nothing is registered. */
export async function unregisterThisDevice(): Promise<void> {
  const s = stored();
  if (!s) return;
  const { error } = await supabase.rpc('unregister_staff_device', {
    p_platform: s.platform,
    p_key: s.key,
  });
  if (error) throw error;
  localStorage.removeItem(KEY);
}
