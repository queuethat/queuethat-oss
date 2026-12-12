-- Location finder, phase 1 (#136): the schema (LF-1.1, #137) and the public directory (LF-1.2, #138).
--
-- Expand-only. An organization opts in by choosing a public slug; its listed locations then appear
-- on the guest page /find/{public_slug}. Locations gain structured address parts and a listed flag.
-- Coordinates are the existing lat/lng (2B-Q10 geofence position): one position per premises, not two.
--
-- New anon entry point api.get_org_directory (interface rule 1). Why: every existing public read is
-- keyed by one location slug, and finding a location of an organization is a new capability.
-- Alternatives (rule 7, plan D-f): (A) one RPC that returns the directory plus live wait for the
-- nearest N, which needs the guest's position on the server; (B) this cacheable directory plus a
-- small live-status read by location ids (LF-1.5). B won: the browser sorts by distance, so the
-- guest's position never leaves the device and there is nothing to log, keep or disclose.

------------------------------------------------------------------------------------------------
-- Organization public slug (renames keep old links working)
------------------------------------------------------------------------------------------------

alter table app.organizations
  add column public_slug text unique
    check (public_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(public_slug) between 2 and 64);
comment on column app.organizations.public_slug is
  'The organization''s address on the location finder, /find/{public_slug}. Null = no finder (the default). '
  'A rename keeps the old slug resolving through app.org_slug_redirects (the five most recent).';
-- Admins set it under the existing organizations_update policy (admin or above).
grant update (public_slug) on app.organizations to authenticated, service_role;

create table app.org_slug_redirects (
  old_slug text primary key,
  org_id uuid not null references app.organizations (id) on delete cascade,
  created_at timestamptz not null default clock_timestamp()
);
create index org_slug_redirects_org_idx on app.org_slug_redirects (org_id);
comment on table app.org_slug_redirects is
  'Former public slugs of an organization, so printed /find links keep working after a rename. '
  'Written only by the trigger on app.organizations.public_slug.';
alter table app.org_slug_redirects enable row level security;
create policy org_slug_redirects_select on app.org_slug_redirects for select to authenticated
  using ((select private.has_role(org_id, null, 'admin')));
grant select on app.org_slug_redirects to authenticated;
grant all on app.org_slug_redirects to service_role;

create function private.track_org_public_slug() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.public_slug is not distinct from old.public_slug then
    return new;
  end if;
  -- Serialize every change touching either slug, so two orgs renaming at once cannot both pass the
  -- check below before either commits (the next statement then sees the other's committed redirect).
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('org_public_slug:' || s))
  from unnest(array[new.public_slug, case when tg_op = 'UPDATE' then old.public_slug end]) s
  where s is not null
  order by s;
  if new.public_slug is not null then
    -- Another organization's old slug stays theirs: its printed links must not land somewhere else.
    if exists (select 1 from app.org_slug_redirects r where r.old_slug = new.public_slug and r.org_id <> new.id) then
      raise exception 'slug_taken';
    end if;
    -- Taking back one's own old slug makes it current again.
    delete from app.org_slug_redirects r where r.old_slug = new.public_slug;
  end if;
  if tg_op = 'UPDATE' and old.public_slug is not null then
    insert into app.org_slug_redirects (old_slug, org_id) values (old.public_slug, new.id)
    on conflict (old_slug) do nothing;
    -- An org keeps its five most recent former slugs; older ones are released, so renaming in a loop
    -- cannot reserve names forever.
    delete from app.org_slug_redirects r
    where r.org_id = new.id
      and r.old_slug not in (select x.old_slug from app.org_slug_redirects x where x.org_id = new.id
                             order by x.created_at desc, x.old_slug limit 5);
  end if;
  return new;
end $$;
revoke all on function private.track_org_public_slug() from public, anon, authenticated;
create trigger track_org_public_slug before insert or update of public_slug on app.organizations
  for each row execute function private.track_org_public_slug();

------------------------------------------------------------------------------------------------
-- Location address parts and listed flag
------------------------------------------------------------------------------------------------

alter table app.locations
  add column city text check (length(btrim(city)) between 1 and 120),
  add column region text check (length(btrim(region)) between 1 and 120),
  add column postal_code text check (length(btrim(postal_code)) between 1 and 20),
  add column listed boolean not null default true;
comment on column app.locations.city is 'City or town, for the location finder''s text filter and cards. Null = not set.';
comment on column app.locations.region is 'Province, state or county, shown on finder cards. Null = not set.';
comment on column app.locations.postal_code is 'Postal or ZIP code, for the location finder''s text filter. Null = not set.';
comment on column app.locations.listed is
  'Shown on the organization''s location finder (/find/{public_slug}). False hides it there only; its own '
  '/q and /b pages keep working.';

------------------------------------------------------------------------------------------------
-- Public directory
------------------------------------------------------------------------------------------------

create type api.directory_location as (
  id uuid,
  slug text,
  name text,
  address text,
  city text,
  region text,
  postal_code text,
  country_code text,
  lat double precision,
  lng double precision,
  tz text,
  hours jsonb,
  joinable boolean,
  bookable boolean
);
create type api.org_directory as (
  org_name text,
  public_slug text,
  logo_url text,
  brand_primary text,
  hide_product_branding boolean,
  locations api.directory_location[]
);
grant usage on type api.directory_location, api.org_directory to anon, authenticated, service_role;

create function private.org_by_public_slug(p_slug text) returns app.organizations
language sql stable security definer set search_path = '' as $$
  select o.* from app.organizations o
  where o.status = 'active'
    and o.public_slug is not null
    and o.id = coalesce(
      (select x.id from app.organizations x where x.public_slug = p_slug),
      (select r.org_id from app.org_slug_redirects r where r.old_slug = p_slug))
$$;
revoke all on function private.org_by_public_slug(text) from public, anon, authenticated;
comment on function private.org_by_public_slug(text) is
  'The active organization whose finder is at p_slug (its current or a former public slug), or null: '
  'unknown, suspended, pending deletion, or the finder switched off (public_slug cleared).';

create function api.get_org_directory(p_org_slug text) returns api.org_directory
language plpgsql stable security definer set search_path = '' as $$
declare
  o app.organizations := private.org_by_public_slug(p_org_slug);
  result api.org_directory;
begin
  if o.id is null then
    raise exception 'not_found';
  end if;
  select o.name, o.public_slug,
         case when o.logo_path is not null then '/storage/v1/object/public/branding/' || o.logo_path end,
         o.brand_primary, o.hide_product_branding,
         coalesce(array_agg(row(
           l.id, l.slug, l.name, l.address, l.city, l.region, l.postal_code, l.country_code,
           l.lat, l.lng, l.tz,
           (select coalesce(jsonb_agg(jsonb_build_object('weekday', b.weekday, 'opens', b.opens, 'closes', b.closes)
                                      order by b.weekday, b.opens), '[]')
            from app.business_hours b where b.location_id = l.id),
           exists (select 1 from app.queues q where q.location_id = l.id and q.archived_at is null),
           exists (select 1 from app.booking_policies bp join app.services s on s.id = bp.service_id
                   where bp.location_id = l.id and bp.bookable and s.active)
         )::api.directory_location order by l.name, l.slug) filter (where l.id is not null), '{}')
  into result
  from (select 1) one
  -- At most 500 locations (plan D-a); bigger organizations need the server-side nearest query (LF-2.5).
  left join lateral (select x.* from app.locations x where x.org_id = o.id and x.listed
                     order by x.name, x.slug limit 500) l on true;
  return result;
end $$;
revoke all on function api.get_org_directory(text) from public;
grant execute on function api.get_org_directory(text) to anon, authenticated, service_role;
comment on function api.get_org_directory(text) is
  'The location finder''s directory of an organization, by its public slug or a former one (public_slug in '
  'the result is always the current one): organization name, logo path under the API origin, brand colour, '
  'hide_product_branding, and the listed locations (at most 500) sorted by name with its slug, address parts, country, '
  'lat/lng (the premises position, public once listed; null when not set), timezone, weekly hours [{weekday 0=Sunday, opens, closes}] (empty = open all '
  'day; dated exceptions are not included, the live read reports open state), joinable (has a line) and '
  'bookable (has a bookable active service). Public data only: no contact details, no guest data. '
  'Raises not_found for an unknown slug, an organization that is suspended or pending deletion, or one '
  'whose finder is off (no public slug).';

notify pgrst, 'reload schema';
