import { useEffect } from 'react';

/**
 * Marks the page while the console shows its touch layout (a phone, or a landscape tablet), so the
 * `touch-app:` style variant applies in the rows and in sheets drawn outside the console's tree.
 */
export function TouchAppMarker() {
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-touch-app', '');
    return () => root.removeAttribute('data-touch-app');
  }, []);
  return null;
}
