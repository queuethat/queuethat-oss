import { plugins } from './plugins.ts';

export type PushStatus = 'granted' | 'denied' | 'unsupported';
export type NotificationTarget = 'queue' | 'today' | 'inbox';
export interface NotificationTap {
  target: NotificationTarget;
  visitId?: string;
}

const TARGETS: readonly NotificationTarget[] = ['queue', 'today', 'inbox'];

/** Where a tapped alert opens, from its `target` and `visit_id` data; anything else opens the queue. */
export function tapTarget(data: Record<string, unknown> | undefined): NotificationTap {
  const target = TARGETS.find((t) => t === data?.target) ?? 'queue';
  const visitId = typeof data?.visit_id === 'string' ? data.visit_id : undefined;
  return visitId ? { target, visitId } : { target };
}

/**
 * Asks for alert permission once and registers with APNs; `onToken` receives the device token
 * for the server. A browser answers 'unsupported' and asks nothing.
 */
export async function registerPush(
  onToken: (token: string) => void,
  onError: (message: string) => void = () => {},
): Promise<PushStatus> {
  const p = plugins();
  if (!p) return 'unsupported';
  const { plugin } = await p.push();
  let { receive } = await plugin.checkPermissions();
  if (receive === 'prompt' || receive === 'prompt-with-rationale') {
    ({ receive } = await plugin.requestPermissions());
  }
  if (receive !== 'granted') return 'denied';
  await plugin.addListener('registration', ({ value }) => onToken(value));
  await plugin.addListener('registrationError', ({ error }) => onError(error));
  await plugin.register();
  return 'granted';
}

/** Calls `onTap` when staff open the app from an alert. Returns a function that stops listening. */
export async function onNotificationTap(
  onTap: (tap: NotificationTap) => void,
): Promise<() => Promise<void>> {
  const p = plugins();
  if (!p) return async () => {};
  const { plugin } = await p.push();
  const handle = await plugin.addListener('pushNotificationActionPerformed', ({ notification }) =>
    onTap(tapTarget(notification.data as Record<string, unknown> | undefined)),
  );
  return () => handle.remove();
}
