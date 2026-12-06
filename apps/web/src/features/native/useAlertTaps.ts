import { isNative, onNotificationTap } from '@qm/native';
import { useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';

/** In the iOS app, opening an alert lands on the staff path it names. */
export function useAlertTaps(): void {
  const router = useRouter();
  useEffect(() => {
    if (!isNative()) return;
    let stop: (() => Promise<void>) | undefined;
    let unmounted = false;
    void onNotificationTap(({ path }) => void router.navigate({ href: path })).then(
      (remove) => {
        if (unmounted) void remove();
        else stop = remove;
      },
      () => {},
    );
    return () => {
      unmounted = true;
      void stop?.();
    };
  }, [router]);
}
