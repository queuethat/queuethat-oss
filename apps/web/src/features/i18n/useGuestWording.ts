import { useEffect } from 'react';
import i18next, { setGuestText } from '../../lib/i18n.ts';
import {
  detectLocale,
  offeredLocales,
  savedLocale,
  setGuestLocale,
  type GuestLocale,
} from '../../lib/locale.ts';

/** What the guest payloads (location, visit status, TV board) carry about a business's wording. */
export interface GuestWordingPayload {
  guest_text?: unknown;
  guest_locales?: string[] | null;
}

/**
 * Shows the business's own wording while a guest page is mounted, and keeps the page in one of the
 * languages the location offers: a guest whose language is not offered gets their next browser
 * language that is, else English (else the first offered). `persist` is off on the shared kiosk.
 * Returns the offered languages for the picker.
 */
export function useGuestWording(
  payload: GuestWordingPayload | null | undefined,
  { persist = true }: { persist?: boolean } = {},
): GuestLocale[] {
  const text = payload?.guest_text;
  const enabled = payload?.guest_locales ?? null;
  const loaded = !!payload;
  useEffect(() => {
    if (!loaded) return;
    setGuestText(text);
  }, [loaded, text]);
  useEffect(() => () => setGuestText({}), []);

  const key = enabled?.join(',') ?? '';
  useEffect(() => {
    if (!loaded) return;
    const offered = offeredLocales(enabled);
    if (offered.includes(i18next.language as GuestLocale)) return;
    const next = detectLocale(persist ? savedLocale() : null, navigator.languages ?? [], offered);
    void setGuestLocale(i18next, next, false);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` stands for `enabled`
  }, [loaded, key, persist]);
  return offeredLocales(enabled);
}
