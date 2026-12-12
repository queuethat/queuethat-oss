-- #282 (ADR 0014): outside busy time of a member blocks their bookable slots.
--
-- app.staff_busy holds busy ranges per member and org, each owned by a source (a calendar connection
-- today; any sync can be one). Only start and end are stored: no title, attendee or place. The slot
-- engine treats a range like a day off for that member; on a provider line it hides the slot even
-- without availability windows. private.book_core checks the same candidates, so booking a slot
-- that just became busy is refused too.
--
-- Alternatives (interface rule 7), see docs/architecture/adr/0014-calendar-sync.md: (A) rows in
-- app.time_blocks: needs a staff resource per location, managers edit them, the grid shows them;
-- (B) a no-op private.ext_staff_busy hook: ee/ ships no migrations, so nothing here could fill it;
-- (C) a generic table the engine reads (chosen).

create table app.staff_busy (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  user_id uuid not null,
  source_id uuid not null,
  during tstzrange not null check (not isempty(during) and not lower_inf(during) and not upper_inf(during)),
  foreign key (org_id, user_id) references app.memberships (org_id, user_id) on delete cascade
);
create index staff_busy_member_idx on app.staff_busy using gist (org_id, user_id, during);
create index staff_busy_source_idx on app.staff_busy (source_id);
comment on table app.staff_busy is
  'Busy ranges of a member from outside QueueThat (#282), start and end only. Each source replaces its '
  'own rows (private.replace_staff_busy). Read by private.slot_candidates.';

alter table app.staff_busy enable row level security;
-- a member sees their own busy ranges; nobody writes them through the API
create policy staff_busy_select on app.staff_busy for select to authenticated
  using (user_id = (select auth.uid()));
revoke insert, update, delete, truncate on app.staff_busy from authenticated;
grant select on app.staff_busy to authenticated;
grant all on app.staff_busy to service_role;

create function private.replace_staff_busy(p_org_id uuid, p_user_id uuid, p_source_id uuid, p_ranges tstzrange[])
returns int
language plpgsql volatile set search_path = '' as $$
declare v_count int;
begin
  delete from app.staff_busy where source_id = p_source_id;
  insert into app.staff_busy (org_id, user_id, source_id, during)
  select p_org_id, p_user_id, p_source_id, r
  from unnest(coalesce(p_ranges, '{}')) r
  where r is not null and not isempty(r) and not lower_inf(r) and not upper_inf(r)
  limit 5000;
  get diagnostics v_count = row_count;
  return v_count;
end $$;
revoke all on function private.replace_staff_busy(uuid, uuid, uuid, tstzrange[]) from public, anon, authenticated;
comment on function private.replace_staff_busy(uuid, uuid, uuid, tstzrange[]) is
  'Replaces every busy range of one source with p_ranges (empty, infinite or null ranges are dropped; at '
  'most 5000 kept). Returns the number stored. Does not check that the member belongs to the org: the '
  'foreign key does. An empty array clears the source.';

-- redefines private.slot_candidates from 20261122085036_location_services_switch.sql
-- (its zone conversions are the ones 20261123193342_manitoba_zone_fix.sql gave it: private.zone)
CREATE OR REPLACE FUNCTION private.slot_candidates(p_service_id uuid, p_from date, p_to date, p_now timestamp with time zone DEFAULT now(), p_ignore_capacity boolean DEFAULT false)
 RETURNS SETOF private.slot_candidate
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  s app.services;
  bp app.booking_policies;
  l app.locations;
  dur int;
  today date;
  has_rules boolean;
  v_provider uuid;
begin
  select * into s from app.services where id = p_service_id and active;
  select * into bp from app.booking_policies where service_id = p_service_id and bookable;
  if s.id is null or bp.id is null then return; end if;
  -- #75: a service no queue offers cannot be booked (appointments need a queue).
  if private.service_queue(s.id) is null then return; end if;
  select * into l from app.locations where id = s.location_id;
  if not exists (select 1 from app.organizations o where o.id = l.org_id and o.status = 'active') then return; end if;
  dur := coalesce(bp.duration_minutes, s.expected_minutes);
  -- #1388: a provider line with its person takes bookings for that person only. Every availability window
  -- of the service (an "anyone" window too) is theirs, and other people's windows don't count.
  -- #75: only when one queue offers the service. A service several lines offer is not tied to the first
  -- line's person: anyone with availability can take it (which person's line it lands in is a later rule).
  select q.provider_user_id into v_provider from app.queues q
  where q.id = private.service_queue(s.id) and q.kind = 'provider'
    and (select count(*) from app.queue_services qs join app.queues oq on oq.id = qs.queue_id
         where qs.service_id = s.id and oq.archived_at is null) = 1;
  today := (p_now at time zone private.zone(l.tz))::date;
  has_rules := exists (select 1 from app.availability_rules r
                       where r.location_id = l.id and (r.service_id is null or r.service_id = s.id));

  return query
  with days as (
    select gs::date as d from generate_series(greatest(p_from, today), least(p_to, today + bp.max_days_ahead), '1 day') gs
  ),
  biz as ( -- opening windows as instants (a window may cross midnight)
    select d.d,
           (d.d + o.opens) at time zone private.zone(l.tz) as w_start,
           (d.d + case when o.closes <= o.opens then 1 else 0 end + o.closes) at time zone private.zone(l.tz) as w_end
    from days d
    cross join lateral (
      select e.opens, e.closes from app.hours_exceptions e
      where e.location_id = l.id and e.date = d.d and not e.closed
      union all
      select h.opens, h.closes from app.business_hours h
      where h.location_id = l.id and h.weekday = extract(dow from d.d)
        and not exists (select 1 from app.hours_exceptions e where e.location_id = l.id and e.date = d.d)
    ) o
  ),
  avail as ( -- availability windows per staff member (null = any staff; the line's person on a provider line)
    select d.d, coalesce(r.staff_user_id, v_provider) as staff_user_id,
           (d.d + r.starts) at time zone private.zone(l.tz) as a_start,
           (d.d + case when r.ends <= r.starts then 1 else 0 end + r.ends) at time zone private.zone(l.tz) as a_end
    from days d join app.availability_rules r
      on r.location_id = l.id and (r.service_id is null or r.service_id = s.id)
     and r.weekday = extract(dow from d.d)
     and (r.valid_from is null or d.d >= r.valid_from) and (r.valid_to is null or d.d <= r.valid_to)
    where v_provider is null or coalesce(r.staff_user_id, v_provider) = v_provider
    union all
    select x.local_date, coalesce(x.staff_user_id, v_provider),
           (x.local_date + x.starts) at time zone private.zone(l.tz),
           (x.local_date + case when x.ends <= x.starts then 1 else 0 end + x.ends) at time zone private.zone(l.tz)
    from app.availability_exceptions x
    where x.location_id = l.id and x.kind = 'extra' and x.local_date between p_from and p_to
      and (v_provider is null or coalesce(x.staff_user_id, v_provider) = v_provider)
  ),
  off as ( -- unavailable windows (null staff = everyone; null times = the whole day)
    select x.staff_user_id,
           tstzrange((x.local_date + coalesce(x.starts, time '00:00')) at time zone private.zone(l.tz),
                     case when x.starts is null then (x.local_date + 1) at time zone private.zone(l.tz)
                          else (x.local_date + case when x.ends <= x.starts then 1 else 0 end + x.ends) at time zone private.zone(l.tz) end) as r
    from app.availability_exceptions x
    where x.location_id = l.id and x.kind = 'unavailable' and x.local_date between p_from - 1 and p_to
  ),
  busy as ( -- #282: outside busy time of the org's members (app.staff_busy), only over this range
    select sb.user_id, sb.during from app.staff_busy sb
    where sb.org_id = l.org_id
      and sb.during && tstzrange((p_from - 1)::timestamp at time zone private.zone(l.tz), (p_to + 2)::timestamp at time zone private.zone(l.tz))
  ),
  rs as ( -- resources that can serve the service
    select ctr.id from app.counters ctr
    where ctr.location_id = l.id and ctr.active
      and (not exists (select 1 from app.service_resources m where m.service_id = s.id)
           or exists (select 1 from app.service_resources m where m.service_id = s.id and m.counter_id = ctr.id))
  ),
  cand as (
    select (b.w_start + m * interval '1 minute') as st,
           (b.w_start + (m + dur) * interval '1 minute') as en,
           b.d
    from biz b
    cross join lateral generate_series(bp.slot_offset_minutes,
        (extract(epoch from (b.w_end - b.w_start)) / 60)::int - dur, bp.slot_minutes) m
  ),
  checked as (
    select c.st, c.en, c.d,
      -- staff who could take the slot: covered by an availability window, not off, not double-booked
      (select coalesce(array_agg(distinct a.staff_user_id), '{}'::uuid[]) from avail a
        where a.staff_user_id is not null and a.d = c.d and a.a_start <= c.st and a.a_end >= c.en
          and not exists (select 1 from off f where (f.staff_user_id is null or f.staff_user_id = a.staff_user_id)
                          and f.r && tstzrange(c.st, c.en))
          and not exists (select 1 from busy b where b.user_id = a.staff_user_id and b.during && tstzrange(c.st, c.en))
          and not exists (select 1 from app.time_blocks tb join app.counters bc on bc.id = tb.counter_id
                          where bc.location_id = l.id and bc.kind = 'staff' and bc.member_user_id = a.staff_user_id
                            and tb.during && tstzrange(c.st, c.en))
          and not exists (select 1 from app.appointments ap
                          where ap.staff_user_id = a.staff_user_id and (ap.status in ('booked', 'checked_in') or ap.payment_due_at is not null)
                            and ap.starts_at >= c.st - interval '1 day' and ap.starts_at < c.en + interval '1 day'
                            and tstzrange(ap.starts_at - bp.buffer_before_minutes * interval '1 minute',
                                          ap.ends_at + bp.buffer_after_minutes * interval '1 minute') && tstzrange(c.st, c.en))
      ) as free_staff,
      exists (select 1 from avail a where a.staff_user_id is null and a.d = c.d and a.a_start <= c.st and a.a_end >= c.en) as any_staff,
      exists (select 1 from off f where f.staff_user_id is null and f.r && tstzrange(c.st, c.en)) as closed_all,
      -- #282: a provider line's person is busy elsewhere (counts with or without availability windows)
      (v_provider is not null and exists (select 1 from busy b where b.user_id = v_provider
                                           and b.during && tstzrange(c.st, c.en))) as provider_busy,
      -- 2B-A11: every resource that can do the service (its mapped resources, else all active ones at the
      -- location) is blocked during the slot.
      (exists (select 1 from rs) and not exists (
         select 1 from rs where not exists (select 1 from app.time_blocks tb
                                            where tb.counter_id = rs.id and tb.during && tstzrange(c.st, c.en)))) as blocked_all,
      (select count(*)::int from app.appointments ap
        where (bp.buffer_before_minutes > 0 or bp.buffer_after_minutes > 0)
          and ap.service_id = s.id and ap.staff_user_id is null and (ap.status in ('booked', 'checked_in') or ap.payment_due_at is not null)
          and ap.starts_at <> c.st and ap.starts_at >= c.st - interval '1 day' and ap.starts_at < c.en + interval '1 day'
          and tstzrange(ap.starts_at - bp.buffer_before_minutes * interval '1 minute',
                        ap.ends_at + bp.buffer_after_minutes * interval '1 minute') && tstzrange(c.st, c.en)) as overlap,
      coalesce((select cr.capacity from app.capacity_rules cr
                where cr.service_id = s.id and cr.scope = 'slot'
                  and (cr.local_date = c.d or (cr.local_date is null and (cr.weekday is null or cr.weekday = extract(dow from c.d))))
                order by (cr.local_date is not null) desc, (cr.weekday is not null) desc limit 1), 1) as cap,
      (select cr.capacity from app.capacity_rules cr
        where cr.service_id = s.id and cr.scope = 'day'
          and (cr.local_date = c.d or (cr.local_date is null and (cr.weekday is null or cr.weekday = extract(dow from c.d))))
        order by (cr.local_date is not null) desc, (cr.weekday is not null) desc limit 1) as day_cap,
      coalesce((select n.count from app.appointment_slot_counts n where n.service_id = s.id and n.slot_start = c.st), 0) as used,
      coalesce((select n.count from app.appointment_day_counts n where n.service_id = s.id and n.local_date = c.d), 0) as day_used
    from cand c
    where c.st >= p_now + bp.min_notice_minutes * interval '1 minute'
  )
  select k.st, k.en,
         case when p_ignore_capacity then 1 else least(k.cap - k.used - k.overlap, coalesce(k.day_cap - k.day_used, 1000000),
              case when k.any_staff or not has_rules then 1000000 else cardinality(k.free_staff) end)::int end,
         k.free_staff, k.any_staff
  from checked k
  where not k.closed_all and not k.blocked_all and not k.provider_busy
    and (not has_rules or k.any_staff or cardinality(k.free_staff) > 0)
    and (p_ignore_capacity or least(k.cap - k.used - k.overlap, coalesce(k.day_cap - k.day_used, 1000000),
              case when k.any_staff or not has_rules then 1000000 else cardinality(k.free_staff) end) > 0)
  order by k.st;
end $function$;


notify pgrst, 'reload schema';
