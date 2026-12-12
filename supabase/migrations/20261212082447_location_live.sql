-- Location finder, phase 1 (#136): live status for the cards a guest is looking at (LF-1.5, #141).
--
-- New anon entry point api.get_org_live (interface rule 1). Why: get_location_public and
-- get_location_wait answer for one location slug each, so a list of 10 cards would cost 10 calls,
-- and neither reports the next bookable slot. Alternatives (rule 7, plan D-f/D-h): (A) fold the live
-- fields into api.get_org_directory, which would compute waits and slots for every location of the
-- org (up to 500) on each load and make the directory uncacheable; (B) this small read for at most
-- 20 location ids the guest is looking at. B won: the cost follows what is on screen, and the
-- directory stays static. No new realtime topic (I-5): the page polls this read.
--
-- The database owns every rule here (interface rule 2): open state and the next change come from
-- private.location_open_at / location_next_change, accepting from queue_not_accepting_reason plus the
-- hourly online ceiling (as get_location_wait), the wait from private.queue_eta, and the next slot from
-- private.available_slots, which already subtracts time blocks (so imported calendar busy time counts).

create type api.location_live as (
  location_id uuid,
  open_now boolean,
  next_change_at timestamptz,
  accepting boolean,
  not_accepting_reason text,
  waiting_count int,
  eta_state api.eta_state,
  eta_low int,
  eta_high int,
  next_slot_at timestamptz,
  as_of timestamptz
);
grant usage on type api.location_live to anon, authenticated, service_role;

create function api.get_org_live(p_org_slug text, p_location_ids uuid[]) returns setof api.location_live
language plpgsql stable security definer set search_path = '' set statement_timeout = '3s' as $$
declare
  o app.organizations := private.org_by_public_slug(p_org_slug);
begin
  if p_location_ids is null or cardinality(p_location_ids) > 20 then
    raise exception 'invalid_input';
  end if;
  if o.id is null then
    raise exception 'not_found';
  end if;

  return query
  select l.id,
         private.location_open_at(l.id, now()),
         private.location_next_change(l.id, now()),
         coalesce(qs.accepting, false),
         case when not coalesce(qs.accepting, false) then coalesce(qs.first_reason, 'closed') end,
         coalesce(qs.waiting, 0),
         best.eta_state, best.eta_low, best.eta_high,
         slot.next_at,
         now()
  from app.locations l
  -- Lines: any accepting, the waiting total, and why the first line refuses when none accepts.
  left join lateral (
    select bool_or(q.reason is null) as accepting,
           sum(q.waiting)::int as waiting,
           (array_agg(q.reason order by q.sort_order, q.name))[1] as first_reason
    from (
      select x.sort_order, x.name,
             (select count(*)::int from app.visits v where v.queue_id = x.id and v.status = 'waiting') as waiting,
             -- Same rule as get_location_wait: this is an online entry point, so the hourly ceiling counts.
             coalesce(private.queue_not_accepting_reason(x.id),
                      case when app.online_joins_paused_until(x) is not null then 'online_full' end) as reason
      from app.queues x
      where x.location_id = l.id and x.archived_at is null
    ) q
  ) qs on true
  -- The wait a guest would get on the quickest accepting line.
  left join lateral (
    select e.eta_state, e.eta_low, e.eta_high
    from app.queues x
    cross join lateral private.queue_eta(x.id) e
    where x.location_id = l.id and x.archived_at is null
      and private.queue_not_accepting_reason(x.id) is null
      and app.online_joins_paused_until(x) is null
    order by e.eta_low is null, e.eta_low, x.sort_order, x.name
    limit 1
  ) best on true
  -- The earliest bookable slot in the next 7 local days, over every bookable service; a month the
  -- deployment closed to bookings (private.ext_booking_month_full) is skipped as get_available_slots does.
  left join lateral (
    select min(s.slot_start) as next_at
    from app.services sv
    join app.booking_policies bp on bp.service_id = sv.id and bp.bookable
    cross join lateral private.available_slots(
      sv.id, (now() at time zone private.zone(l.tz))::date, (now() at time zone private.zone(l.tz))::date + 7) s
    where sv.location_id = l.id and sv.active and s.remaining > 0 and s.slot_start > now()
      and not private.ext_booking_month_full(
        l.id, date_trunc('month', (s.slot_start at time zone private.zone(l.tz))::date)::date)
  ) slot on true
  where l.org_id = o.id and l.listed and l.id = any (p_location_ids)
  order by l.name, l.id;
end $$;
revoke all on function api.get_org_live(text, uuid[]) from public;
grant execute on function api.get_org_live(text, uuid[]) to anon, authenticated, service_role;
comment on function api.get_org_live(text, uuid[]) is
  'Live status of up to 20 listed locations of the organization whose finder is at p_org_slug (current '
  'or former public slug), one row per location: open_now and next_change_at (when it next opens or '
  'closes by its hours; null when it never changes within 14 days), accepting (any line takes online '
  'joins now) with not_accepting_reason from the first line when none does (queue_not_accepting_reason '
  'values, or online_full), the total waiting, the ETA on the quickest accepting line (eta_state and '
  'range as get_location_wait; null when none accepts), next_slot_at (the earliest bookable slot in the '
  'next 7 local days, null when none) and the server time. Ids of other organizations, unlisted or '
  'unknown locations are ignored. Counts and ranges only, no guest data. Raises invalid_input for a '
  'null list or more than 20 ids, not_found as api.get_org_directory.';

notify pgrst, 'reload schema';
