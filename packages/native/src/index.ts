export { isNative } from './platform.ts';
export { nativeAuthStorage, type AuthStorage } from './auth-storage.ts';
export { haptic, keepAwake, setBadge } from './device.ts';
export {
  onNotificationTap,
  registerPush,
  tapTarget,
  type NotificationTap,
  type NotificationTarget,
  type PushStatus,
} from './push.ts';
