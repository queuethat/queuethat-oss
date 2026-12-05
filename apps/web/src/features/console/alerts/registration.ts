import { supabase } from '../../../lib/supabase.ts';

// Kept apart from device.ts (which pulls in the push subscription code) so sign-out and operator
// switch can unregister without loading it.

export const KEY = 'qm.staff.alerts.device';

export interface Stored {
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
 * Turns alerts off for this device: api.unregister_staff_device, then forgets the local record.
 * Safe to call when nothing is registered. Allowed under an operator token, so sign-out and an
 * operator switch can always clean up.
 */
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

/**
 * Unregisters when the person changes (sign-out, operator switch, lock) and never blocks that
 * change: if the server can't be reached the local record stays so the next sign-in retries, and
 * registering the device as someone else moves it on the server anyway.
 */
export async function unregisterBeforeLeaving(): Promise<void> {
  try {
    await unregisterThisDevice();
  } catch {
    // The person is leaving; a failed cleanup must not trap them signed in.
  }
}
