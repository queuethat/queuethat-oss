import { useQuery } from '@tanstack/react-query';
import { useTranslation } from '../../lib/translation.tsx';
import { appConfig } from '../../lib/config.ts';
import { isNative } from '../../lib/platform.ts';
import { isOlder } from './minVersion.ts';

/** This app build's own version, set by the native build; empty in a browser. */
const NATIVE_VERSION = import.meta.env.VITE_NATIVE_VERSION ?? '';

/**
 * Native only: asks the server which app version it still supports (`minNativeVersion` in
 * /version.json) and says whether this build is older. Network trouble never blocks anyone.
 */
export function useNativeUpdateRequired(): boolean {
  const native = isNative();
  const { data } = useQuery({
    queryKey: ['native', 'min-version'],
    enabled: native && NATIVE_VERSION !== '',
    retry: false,
    refetchInterval: 15 * 60_000,
    queryFn: async () => {
      const base = appConfig().publicUrl.replace(/\/$/, '');
      const response = await fetch(`${base}/version.json?t=${Date.now()}`, { cache: 'no-store' });
      if (!response.ok) throw new Error(`version.json ${response.status}`);
      return ((await response.json()) as { minNativeVersion?: string }).minNativeVersion ?? '';
    },
  });
  return native && !!data && isOlder(NATIVE_VERSION, data);
}

/** Shown instead of the app when the server needs a newer build than this one. */
export function UpdateRequired() {
  const { t } = useTranslation('common');
  return (
    <main className="page-message" role="alert" data-testid="update-required">
      <h1>{t('nativeUpdate.title')}</h1>
      <p>{t('nativeUpdate.body')}</p>
    </main>
  );
}
