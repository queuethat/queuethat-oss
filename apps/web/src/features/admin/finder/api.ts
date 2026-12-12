import { errorCode } from '@qm/domain';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase.ts';

/** The same format the database checks on `organizations.public_slug`. */
export const PUBLIC_SLUG_PATTERN = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** True when `slug` is a valid finder address (2-64 characters, lowercase words joined by hyphens). */
export function isPublicSlug(slug: string): boolean {
  return slug.length >= 2 && slug.length <= 64 && PUBLIC_SLUG_PATTERN.test(slug);
}

/** A suggested finder address from the organization's name: "Acme Hair & Co." -> "acme-hair-co". */
export function suggestSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
}

export interface FinderLocation {
  id: string;
  name: string;
  slug: string;
  city: string | null;
  postalCode: string | null;
  hasPosition: boolean;
  listed: boolean;
}

const key = (orgId: string) => ['admin', 'finder', orgId];

/** The org's finder address and its locations, read under RLS (admins see every location). */
export const finderQuery = (orgId: string) =>
  queryOptions({
    queryKey: key(orgId),
    queryFn: async () => {
      const [org, locations] = await Promise.all([
        supabase.schema('app').from('organizations').select('public_slug').eq('id', orgId).single(),
        supabase
          .schema('app')
          .from('locations')
          .select('id, name, slug, city, postal_code, lat, lng, listed')
          .eq('org_id', orgId)
          .order('name'),
      ]);
      if (org.error) throw org.error;
      if (locations.error) throw locations.error;
      return {
        publicSlug: org.data.public_slug,
        locations: locations.data.map((l): FinderLocation => ({
          id: l.id,
          name: l.name,
          slug: l.slug,
          city: l.city,
          postalCode: l.postal_code,
          hasPosition: l.lat !== null && l.lng !== null,
          listed: l.listed,
        })),
      };
    },
  });

/** Maps a failed slug save: a slug in use (now or formerly) is `slug_taken`, a bad one `invalid_input`. */
export function slugErrorCode(error: unknown): string {
  const { code } = (error ?? {}) as { code?: string };
  if (code === '23505') return 'slug_taken';
  if (code === '23514') return 'invalid_input';
  return errorCode(error);
}

/**
 * Sets or clears (null) the finder address. RLS lets admins and owners only; the database keeps the
 * old address working as a redirect and refuses another organization's current or former address.
 */
export function useSetPublicSlug(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (slug: string | null) => {
      const { data, error } = await supabase
        .schema('app')
        .from('organizations')
        .update({ public_slug: slug })
        .eq('id', orgId)
        .select('id');
      if (error) throw new Error(slugErrorCode(error));
      if (data.length === 0) throw new Error('permission_denied');
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(orgId) }),
  });
}

/** Shows or hides one location on the finder (`locations.listed`). */
export function useSetListed(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, listed }: { id: string; listed: boolean }) => {
      const { data, error } = await supabase
        .schema('app')
        .from('locations')
        .update({ listed })
        .eq('id', id)
        .select('id');
      if (error) throw new Error(errorCode(error));
      if (data.length === 0) throw new Error('permission_denied');
    },
    onSettled: () => queryClient.invalidateQueries({ queryKey: key(orgId) }),
  });
}
