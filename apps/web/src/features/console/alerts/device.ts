import { pushPermission, pushToken } from '@qm/native';
import { pushSupport, subscribeToPush, type PushSupport } from '../../guest/push.ts';
import { isNative } from '../../../lib/platform.ts';
import { supabase } from '../../../lib/supabase.ts';
import { KEY, isRegisteredHere, unregisterThisDevice, type Stored } from './registration.ts';

export { isRegisteredHere, unregisterThisDevice };

/** What this device can do for staff alerts. */
export type AlertSupport = PushSupport | 'native' | 'native_blocked';

export async function alertSupport(): Promise<AlertSupport> {
  if (isNative()) {
    return (await pushPermission()) === 'denied' ? 'native_blocked' : 'native';
  }
  return pushSupport();
}

/**
 * Turns alerts on for this device: asks the browser (or the app) for permission, then registers it
 * through api.register_staff_device. Must run from a tap. Rejects with Error('denied') when
 * permission is refused, and with the errors of subscribeToPush (timeout, no_worker).
 */
export async function registerThisDevice(orgId: string, locationId?: string): Promise<void> {
  if (isNative()) {
    const token = await pushToken();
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
