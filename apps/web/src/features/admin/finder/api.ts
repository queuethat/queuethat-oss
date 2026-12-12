import { errorCode } from '@qm/domain';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../../lib/supabase.ts';
import { asLimitReached } from '../limits.ts';
import type { PlannedRow } from './csv.ts';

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

/** One applied row: done, or the error code the database gave. */
export interface ImportResult {
  line: number;
  ok: boolean;
  error?: string;
}

/**
 * Applies a dry-run plan row by row (#140). An update changes only the columns the file has; a new
 * location goes through api.create_location, so plan limits and slug rules hold, then gets its other
 * columns. Rows with errors are skipped; nothing is deleted. Stops at the location limit.
 */
export function useApplyImport(orgId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (rows: PlannedRow[]): Promise<ImportResult[]> => {
      const results: ImportResult[] = [];
      let limitReached = false;
      for (const row of rows) {
        if (row.action === 'error') continue;
        if (limitReached && row.action === 'create') {
          results.push({ line: row.line, ok: false, error: 'limitReached' });
          continue;
        }
        const { name, slug, tz, ...rest } = row.values;
        let id = row.locationId;
        if (row.action === 'create') {
          const created = await supabase.rpc('create_location', {
            p_org_id: orgId,
            p_name: name,
            p_tz: tz!,
            p_slug: slug,
          });
          if (created.error) {
            const limit = asLimitReached(created.error);
            limitReached ||= !!limit;
            results.push({
              line: row.line,
              ok: false,
              error: limit ? 'limitReached' : errorCode(created.error),
            });
            continue;
          }
          id = created.data.location_id!;
        }
        const changes = row.action === 'update' ? { name, ...(tz ? { tz } : {}), ...rest } : rest;
        if (Object.keys(changes).length > 0) {
          const { data, error } = await supabase
            .schema('app')
            .from('locations')
            .update(changes)
            .eq('id', id!)
            .select('id');
          if (error || data.length === 0) {
            results.push({
              line: row.line,
              ok: false,
              error: error ? errorCode(error) : 'permission_denied',
            });
            continue;
          }
        }
        results.push({ line: row.line, ok: true });
      }
      return results;
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: key(orgId) });
      await queryClient.invalidateQueries({ queryKey: ['auth', 'locations'] });
    },
  });
}
