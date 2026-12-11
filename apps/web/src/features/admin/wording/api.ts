import type { GuestText } from '@qm/domain';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase.ts';

/** Where wording is saved: org-wide, or one location (whose keys win). */
export type WordingScope = 'org' | 'location';

export interface WordingSettings {
  org: GuestText;
  location: GuestText;
  /** The location's offered languages; null offers all of them. */
  locales: string[] | null;
}

/** The org's and the location's wording, read under RLS. */
export const wordingQuery = (orgId: string, locationId: string) =>
  queryOptions({
    queryKey: ['admin', 'wording', orgId, locationId],
    queryFn: async (): Promise<WordingSettings> => {
      const [org, location] = await Promise.all([
        supabase.schema('app').from('organizations').select('guest_text').eq('id', orgId).single(),
        supabase
          .schema('app')
          .from('locations')
          .select('guest_text, guest_locales')
          .eq('id', locationId)
          .single(),
      ]);
      if (org.error) throw org.error;
      if (location.error) throw location.error;
      return {
        org: org.data.guest_text as GuestText,
        location: location.data.guest_text as GuestText,
        locales: location.data.guest_locales,
      };
    },
  });

/** Drops blank entries and empty languages, so clearing a field restores the built-in text. */
export function cleanWording(text: GuestText): GuestText {
  const out: GuestText = {};
  for (const [lang, map] of Object.entries(text)) {
    const kept = Object.fromEntries(Object.entries(map).filter(([, v]) => v.trim() !== ''));
    if (Object.keys(kept).length > 0) out[lang] = kept;
  }
  return out;
}

/** The error code of a failed save: wording the database refused gets its own. */
export function wordingErrorCode(error: { code?: string; message?: string } | null) {
  if (error?.code === '23514' && error.message?.includes('guest_text')) return 'guest_text_invalid';
  return 'other';
}

/**
 * Saves one scope's wording (and, for a location, its languages). Only owners and admins may
 * write (RLS); a row RLS hides changes nothing and reads as an error.
 */
export function useSaveWording(orgId: string, locationId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: {
      scope: WordingScope;
      text: GuestText;
      locales?: string[] | null;
    }) => {
      const guest_text = cleanWording(input.text);
      const { data, error } =
        input.scope === 'org'
          ? await supabase
              .schema('app')
              .from('organizations')
              .update({ guest_text })
              .eq('id', orgId)
              .select('id')
          : await supabase
              .schema('app')
              .from('locations')
              .update({ guest_text, guest_locales: input.locales ?? null })
              .eq('id', locationId)
              .select('id');
      if (error) throw new Error(wordingErrorCode(error));
      if (data.length === 0) throw new Error('other');
    },
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: ['admin', 'wording', orgId, locationId] }),
  });
}
