import { keepAwake } from '@qm/native';
import { useEffect } from 'react';

/** Keeps the screen on while `on`; a no-op outside the iOS app. */
export function useKeepAwake(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    void keepAwake(true);
    return () => void keepAwake(false);
  }, [on]);
}
