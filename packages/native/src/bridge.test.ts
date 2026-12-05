import { afterEach, describe, expect, it, vi } from 'vitest';
import { haptic, keepAwake, setBadge } from './device.ts';
import { usePluginsForTest, type Plugins } from './plugins.ts';
import { onNotificationTap, pushPermission, pushToken, registerPush, tapTarget } from './push.ts';

function fakes(permission: string) {
  const listeners = new Map<string, (event: unknown) => void>();
  const push = {
    checkPermissions: vi.fn(async () => ({ receive: permission })),
    requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
    register: vi.fn(async () => listeners.get('registration')?.({ value: 'AB12CD34' })),
    addListener: vi.fn(async (name: string, fn: (event: unknown) => void) => {
      listeners.set(name, fn);
      return { remove: async () => void listeners.delete(name) };
    }),
  };
  const haptics = { impact: vi.fn(async () => {}), notification: vi.fn(async () => {}) };
  const badge = { set: vi.fn(async () => {}), clear: vi.fn(async () => {}) };
  const awake = { keepAwake: vi.fn(async () => {}), allowSleep: vi.fn(async () => {}) };
  const box =
    <T>(plugin: T) =>
    async () => ({ plugin: plugin as never });
  const plugins: Plugins = {
    push: box(push),
    haptics: box(haptics),
    badge: box(badge),
    keepAwake: box(awake),
  };
  return { plugins, push, haptics, badge, awake, listeners };
}

afterEach(() => usePluginsForTest(null));

describe('in a browser', () => {
  it('asks nothing and does nothing', async () => {
    const onToken = vi.fn();
    expect(await registerPush(onToken)).toBe('unsupported');
    await expect(haptic('light')).resolves.toBeUndefined();
    await expect(setBadge(3)).resolves.toBeUndefined();
    await expect(keepAwake(true)).resolves.toBeUndefined();
    await (
      await onNotificationTap(vi.fn())
    )();
    expect(onToken).not.toHaveBeenCalled();
    expect(await pushPermission()).toBe('denied');
    expect(await pushToken()).toBeNull();
  });
});

describe('registerPush', () => {
  it('asks once when undecided and hands over the APNs token', async () => {
    const f = fakes('prompt');
    usePluginsForTest(f.plugins);
    const onToken = vi.fn();
    expect(await registerPush(onToken)).toBe('granted');
    expect(f.push.requestPermissions).toHaveBeenCalledOnce();
    expect(onToken).toHaveBeenCalledWith('ab12cd34');
  });

  it('does not register or ask again after staff said no', async () => {
    const f = fakes('denied');
    usePluginsForTest(f.plugins);
    expect(await registerPush(vi.fn())).toBe('denied');
    expect(f.push.requestPermissions).not.toHaveBeenCalled();
    expect(f.push.register).not.toHaveBeenCalled();
  });
});

describe('pushToken', () => {
  it('resolves with the APNs token in the lowercase hex the server stores', async () => {
    usePluginsForTest(fakes('granted').plugins);
    expect(await pushToken()).toBe('ab12cd34');
  });

  it('resolves null when staff refuse', async () => {
    usePluginsForTest(fakes('denied').plugins);
    expect(await pushToken()).toBeNull();
  });

  it('reports the permission without asking', async () => {
    const f = fakes('prompt-with-rationale');
    usePluginsForTest(f.plugins);
    expect(await pushPermission()).toBe('prompt');
    expect(f.push.requestPermissions).not.toHaveBeenCalled();
  });
});

describe('tapping an alert', () => {
  it('opens the staff path the server sent', async () => {
    const f = fakes('granted');
    usePluginsForTest(f.plugins);
    const onTap = vi.fn();
    const stop = await onNotificationTap(onTap);
    await registerPush(vi.fn());
    f.listeners.get('pushNotificationActionPerformed')?.({
      notification: { data: { url: '/staff?tab=inbox' } },
    });
    expect(onTap).toHaveBeenCalledWith({ path: '/staff?tab=inbox' });
    await stop();
    expect(f.listeners.has('pushNotificationActionPerformed')).toBe(false);
  });

  it('opens a named tab, and the queue for anything else', () => {
    expect(tapTarget({ target: 'today' })).toEqual({ path: '/staff?tab=today' });
    expect(tapTarget({ url: '/admin/billing' })).toEqual({ path: '/staff' });
    expect(tapTarget({ url: '//evil.example/staff' })).toEqual({ path: '/staff' });
    expect(tapTarget({ url: '/staffing' })).toEqual({ path: '/staff' });
    expect(tapTarget(undefined)).toEqual({ path: '/staff' });
  });
});

describe('device', () => {
  it('maps haptics, badge and keep-awake to the plugins', async () => {
    const f = fakes('granted');
    usePluginsForTest(f.plugins);
    await haptic('light');
    await haptic('warning');
    await setBadge(4);
    await setBadge(0);
    await keepAwake(true);
    await keepAwake(false);
    expect(f.haptics.impact).toHaveBeenCalledWith({ style: 'LIGHT' });
    expect(f.haptics.notification).toHaveBeenCalledWith({ type: 'WARNING' });
    expect(f.badge.set).toHaveBeenCalledWith({ count: 4 });
    expect(f.badge.clear).toHaveBeenCalledOnce();
    expect(f.awake.keepAwake).toHaveBeenCalledOnce();
    expect(f.awake.allowSleep).toHaveBeenCalledOnce();
  });
});
