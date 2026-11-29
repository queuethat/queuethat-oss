import { errorCode, type ErrorCode } from '@qm/domain';
import { asLimitReached, limitOf } from '../admin/limits.ts';
import { queryOptions, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../lib/supabase.ts';
import { selectLocation } from '../auth/current.ts';
import { countryOfZone } from './countryOfZone.ts';
import { applyTemplate, type ProviderSetup, type TemplateResult } from './templates.tsx';

export interface BusinessSetup {
  businessName: string;
  /** The owner's own name for the team lists (#88); blank keeps their email there. */
  ownerName?: string;
  locationName: string;
  /**
   * The join page address the owner typed (#85); blank or absent takes the suggestion. Becomes
   * `/q/{slug}` on posters, so it is chosen here rather than derived silently.
   */
  slug?: string;
  address: string;
  timeZone: string;
  queueName: string;
  serviceName: string;
  expectedMinutes: number;
  /** An industry template to apply instead of the hand-made queue and service; null starts blank. */
  templateKey: string | null;
  /** For a template with providers: their personal lines and the optional pool (T4). */
  providers?: ProviderSetup | null;
}

/** What has been created so far; passed back in to resume after a failure. */
export interface Created {
  orgId: string;
  locationId: string;
  queueId?: string;
  /** The join address the database gave the location; fixed once it exists. */
  slug?: string;
  /** Set once a template has been applied; the key makes a retry a no-op. */
  template?: TemplateResult;
}

/** Thrown by `useSetUpBusiness`. `created` says which steps succeeded, so a retry resumes. */
export class SetupError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly created: Created | null,
    /** The queues the plan allows at one location, when the database refused with `plan_limit_reached`. */
    readonly limit?: number,
  ) {
    super(code);
  }
}

/**
 * Creates the organization, its first location and owner membership (api.create_organization),
 * then the address, a first queue and its one service under RLS. Pass `resume` from a previous
 * SetupError to skip what already exists. On success the new location becomes current.
 */
export function useSetUpBusiness() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({
      setup,
      resume,
      createOnly = false,
    }: {
      setup: BusinessSetup;
      resume: Created | null;
      /** Stop once the business and location exist (the end of wizard step 2). */
      createOnly?: boolean;
    }) => {
      let created = resume;
      try {
        if (!created) {
          const { data, error } = await supabase.rpc('create_organization', {
            p_name: setup.businessName,
            p_location_name: setup.locationName,
            p_tz: setup.timeZone,
            ...(setup.slug ? { p_slug: setup.slug } : {}),
          });
          if (error) throw error;
          created = { orgId: data.org_id!, locationId: data.location_id! };
          created = { ...created, slug: await writeDetails(created, setup) };
        }
        if (createOnly) return created;
        if (setup.templateKey) {
          const template =
            created.template ??
            (await applyTemplate(
              created.locationId,
              setup.templateKey,
              created.orgId,
              setup.providers ?? null,
            ));
          return { ...created, template };
        }
        if (!created.queueId) {
          const { data, error } = await supabase
            .schema('app')
            .from('queues')
            .insert({
              org_id: created.orgId,
              location_id: created.locationId,
              name: setup.queueName,
            })
            .select('id')
            .single();
          if (error) throw error;
          created = { ...created, queueId: data.id };
        }
        const app = supabase.schema('app');
        const { data: service, error } = await app
          .from('services')
          .insert({
            org_id: created.orgId,
            location_id: created.locationId,
            name: setup.serviceName,
            expected_minutes: setup.expectedMinutes,
          })
          .select('id')
          .single();
        if (error) throw error;
        const link = await app.from('queue_services').insert({
          org_id: created.orgId,
          location_id: created.locationId,
          queue_id: created.queueId!,
          service_id: service.id,
        });
        if (link.error) throw link.error;
        return created;
      } catch (error) {
        throw new SetupError(
          errorCode(error),
          created,
          limitOf(error) ?? asLimitReached(error)?.limit,
        );
      }
    },
    onSuccess: async (created) => {
      selectLocation(created.locationId);
      await queryClient.invalidateQueries({ queryKey: ['auth', 'memberships'] });
      await queryClient.invalidateQueries({ queryKey: ['auth', 'locations'] });
      await queryClient.invalidateQueries({ queryKey: ['onboarding', 'unfinished'] });
    },
  });
}

/**
 * Writes what steps 1 and 2 collect onto the business that exists: the location's name, time
 * zone, address and country, and the owner's own name. The country follows the time zone (#88), so
 * guests' phone fields start on the right calling code; the owner can change it in the location
 * settings. Used when the business is made and again when the owner goes Back and edits it.
 */
async function writeDetails(created: Created, setup: BusinessSetup): Promise<string> {
  const app = supabase.schema('app');
  const { data: location, error } = await app
    .from('locations')
    .update({
      name: setup.locationName.trim(),
      tz: setup.timeZone,
      address: setup.address.trim() || null,
      country_code: countryOfZone(setup.timeZone) ?? null,
    })
    .eq('id', created.locationId)
    .select('slug')
    .single();
  if (error) throw error;
  const ownerName = setup.ownerName?.trim();
  if (ownerName) {
    const { data: me } = await supabase.auth.getUser();
    const { error: nameError } = await app
      .from('memberships')
      .update({ display_name: ownerName })
      .eq('org_id', created.orgId)
      .eq('user_id', me.user!.id);
    if (nameError) throw nameError;
  }
  return location.slug;
}

/**
 * Back in the wizard edits the business that already exists instead of making another: renames it
 * and rewrites the location's details. The join address is not touched; it is printed on posters,
 * so the database keeps it fixed once the business exists.
 */
export function useUpdateBusiness() {
  return useMutation({
    mutationFn: async ({ created, setup }: { created: Created; setup: BusinessSetup }) => {
      try {
        const { data, error } = await supabase
          .schema('app')
          .from('organizations')
          .update({ name: setup.businessName.trim() })
          .eq('id', created.orgId)
          .select('id');
        if (error) throw error;
        if (data.length === 0) throw new Error('permission_denied');
        await writeDetails(created, setup);
      } catch (error) {
        throw new SetupError(errorCode(error), created);
      }
    },
  });
}

/** IANA zones the browser knows, for the time zone picker. UTC is valid but not listed by Intl. */
export function timeZones(): string[] {
  const zones = Intl.supportedValuesOf('timeZone');
  return zones.includes('UTC') ? zones : ['UTC', ...zones];
}

/** The browser's own time zone, the wizard's default. `Etc/UTC` is normalised to `UTC`. */
export function browserTimeZone(): string {
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone === 'Etc/UTC' ? 'UTC' : zone;
}

/**
 * The join address (slug) a new location would get (#85): `wanted` when it is free, else the
 * location name, else business plus location name, else the name with a random suffix. Read-only;
 * the address is reserved only when the business is created.
 */
export const suggestSlugQuery = (locationName: string, businessName: string, wanted: string) =>
  queryOptions({
    queryKey: ['onboarding', 'suggest-slug', locationName, businessName, wanted],
    queryFn: async () => {
      const { data, error } = await supabase.rpc('suggest_location_slug', {
        p_location_name: locationName,
        p_business_name: businessName,
        ...(wanted ? { p_wanted: wanted } : {}),
      });
      if (error) throw error;
      return data;
    },
    enabled: locationName.trim().length > 0,
    staleTime: 0,
  });

/** The business a signed-in owner already created but never finished: a location and no queue. */
export interface UnfinishedSetup {
  orgId: string;
  locationId: string;
}

/**
 * The owner's business that has a location but no queue anywhere (null when there is none). An owner
 * who closed the tab after the business was created lands back in the wizard at its last step, not
 * on an empty console. Only an owner is sent back, since only they can finish it. A "no" answer is
 * cached for a minute, a "yes" never, so finishing the setup takes effect at once.
 */
export const unfinishedSetupQuery = (userId: string) =>
  queryOptions({
    queryKey: ['onboarding', 'unfinished', userId],
    staleTime: (query) => (query.state.data ? 0 : 60_000),
    queryFn: async (): Promise<UnfinishedSetup | null> => {
      const app = supabase.schema('app');
      const { data: owned, error } = await app
        .from('memberships')
        .select('org_id')
        .eq('user_id', userId)
        .eq('role', 'owner');
      if (error) throw error;
      for (const { org_id: orgId } of owned) {
        const { data: queues, error: queueError } = await app
          .from('queues')
          .select('id')
          .eq('org_id', orgId)
          .is('archived_at', null)
          .limit(1);
        if (queueError) throw queueError;
        if (queues.length > 0) continue;
        const { data: locations, error: locationError } = await app
          .from('locations')
          .select('id')
          .eq('org_id', orgId)
          .order('created_at')
          .limit(1);
        if (locationError) throw locationError;
        if (locations[0]) return { orgId, locationId: locations[0].id };
      }
      return null;
    },
  });

/**
 * How many queues the org's plan allows at one location (`limit.queues` in `org_entitlements`), or
 * null when it is unlimited or unknown. The wizard caps "How many?" to it once the business exists.
 */
export const queueLimitQuery = (orgId: string) =>
  queryOptions({
    queryKey: ['onboarding', 'queue-limit', orgId],
    queryFn: async (): Promise<number | null> => {
      const { data, error } = await supabase.rpc('org_entitlements');
      if (error) throw error;
      const value = (data as Record<string, Record<string, unknown>> | null)?.[orgId]?.[
        'limit.queues'
      ];
      return typeof value === 'number' && value >= 0 ? value : null;
    },
  });
