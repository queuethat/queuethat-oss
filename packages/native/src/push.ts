import { plugins } from './plugins.ts';

export type PushStatus = 'granted' | 'denied' | 'unsupported';
export type PushPermission = 'granted' | 'denied' | 'prompt';
export interface NotificationTap {
  /** An in-app staff path: `/staff`, or `/staff?tab=today` and the like. */
  path: string;
}

const TABS = ['today', 'inbox'] as const;

// The previous registerPush call's listeners, so a second call does not answer twice.
let registration: { remove: () => Promise<void> }[] = [];

/** Where a tapped alert opens: its `url` when that is a staff path, else its `target` tab, else the queue. */
export function tapTarget(data: Record<string, unknown> | undefined): NotificationTap {
  const url = data?.url;
  if (typeof url === 'string' && /^\/staff(?:[/?#]|$)/.test(url)) return { path: url };
  const tab = TABS.find((t) => t === data?.target);
  return { path: tab ? `/staff?tab=${tab}` : '/staff' };
}

/** The alert permission, without asking. A browser answers 'denied'. */
export async function pushPermission(): Promise<PushPermission> {
  const p = plugins();
  if (!p) return 'denied';
  const { receive } = await (await p.push()).plugin.checkPermissions();
  return receive === 'granted' || receive === 'denied' ? receive : 'prompt';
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
  await Promise.all(registration.map((handle) => handle.remove()));
  registration = [
    await plugin.addListener('registration', ({ value }) => onToken(value.toLowerCase())),
    await plugin.addListener('registrationError', ({ error }) => onError(error)),
  ];
  await plugin.register();
  return 'granted';
}

/** The APNs device token after asking for permission, or null when staff refuse. Rejects if APNs fails. */
export function pushToken(timeoutMs = 20_000): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    const done =
      <T>(settle: (value: T) => void) =>
      (value: T) => {
        clearTimeout(timer);
        settle(value);
      };
    registerPush(done(resolve), (message) => done(reject)(new Error(message)))
      .then((status) => status !== 'granted' && done(resolve)(null))
      .catch(done(reject));
  });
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
