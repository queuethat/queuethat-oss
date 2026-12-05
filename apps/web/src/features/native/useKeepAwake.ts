import { keepAwake } from '@qm/native';
import { useEffect } from 'react';

const ignore = () => {};

/** Keeps the screen on while `on`; a no-op outside the iOS app. */
export function useKeepAwake(on: boolean): void {
  useEffect(() => {
    if (!on) return;
    keepAwake(true).catch(ignore);
    return () => void keepAwake(false).catch(ignore);
  }, [on]);
}
