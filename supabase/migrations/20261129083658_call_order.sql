-- #177 (audit S-3): the console lists the waiting line in the order Call next will use, from the
-- database. The ranking moves out of api.call_next into private.call_order so both read one rule.
--
-- Alternative considered: a second ORDER BY in a new function next to call_next. Rejected: the two
-- would drift (assignment, overdue walk-ins, pool fallback). Interface: api.call_next keeps its
-- signature; api.get_call_order and api.get_day_hours are new read-only staff functions.

-- Waiting guests the caller could be sent right now, best first: own line before the pool it pulls
-- from, then guests assigned to the counter, then walk-ins past their quote plus the queue's max
-- delay (ADR 0010 guard), then position. The wait counts from the last time the guest entered the line.
create function private.call_order(p_queue_id uuid, p_counter_id uuid, p_user_id uuid)
returns table (visit_id uuid, rank int)
language sql stable set search_path = '' as $$
  select v.id,
         (row_number() over (
            order by (s.id = q.id) desc,
                     coalesce(v.assigned_counter_id = p_counter_id, false) desc,
                     (v.scheduled_at is null
                      and now() > greatest(v.joined_at, coalesce((select max(e.occurred_at) from app.visit_events e
                                                                   where e.visit_id = v.id and e.to_status = 'waiting'
                                                                     and e.type in ('requeue', 'snoozed', 'moved', 'reinstate', 'undo', 'transferred')), v.joined_at))
                                  + make_interval(mins => coalesce(v.eta_quoted_high, 0) + s.max_walkin_delay_minutes)) desc,
                     v.sort_key, v.id))::int
  from app.queues q
  join app.queues s
    on s.id = q.id
    or (s.id = q.pulls_from and s.kind = 'pool' and s.org_id = q.org_id and s.archived_at is null)
  join app.visits v on v.queue_id = s.id
  where q.id = p_queue_id
    and v.status = 'waiting'
    and v.service_day = private.service_day(q.location_id)
    and private.visit_eligible(v.service_id, v.assigned_counter_id, v.assigned_staff_id,
                               p_counter_id, p_user_id)
$$;
comment on function private.call_order(uuid, uuid, uuid) is
  'The order api.call_next serves the queue''s waiting guests in for that counter and user: rank 1 is '
  'who Call next takes. Own line first, then the pool it pulls from; guests assigned to the counter, '
  'then overdue walk-ins, then position. Only guests the caller is eligible for appear.';
revoke all on function private.call_order(uuid, uuid, uuid) from public, anon, authenticated;

-- redefines api.call_next from 20261109123027_anyone_available_line.sql
create or replace function api.call_next(p_queue_id uuid, p_counter_id uuid, p_idempotency_key uuid)
returns api.visit_row
language plpgsql volatile security definer set search_path = '' as $$
declare
  q app.queues;
  claim record;
  v_id uuid;
  result api.visit_row;
begin
  if p_idempotency_key is null then
    raise exception 'invalid_input';
  end if;

  select * into q from app.queues where id = p_queue_id;
  if not found or not private.has_queue_access(q.org_id, q.id, 'staff') then
    raise exception 'not_found';
  end if;
  if not private.has_permission(q.org_id, q.location_id, 'visits.call') then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  if p_counter_id is not null and not exists (
    select 1 from app.counters c
    where c.id = p_counter_id and c.org_id = q.org_id and c.location_id = q.location_id
      and c.archived_at is null
  ) then
    raise exception 'not_found';
  end if;

  select * into claim from private.claim_idempotent(q.org_id, 'call_next', p_idempotency_key);
  if claim.replay then
    return case when claim.response is null or claim.response = 'null' then null
                else jsonb_populate_record(null::api.visit_row, claim.response) end;
  end if;

  -- Who is next comes from private.call_order, the one place that ranks the waiting line (own line
  -- first, then the pool it pulls from). SKIP LOCKED: a concurrent caller holding the first eligible
  -- visit makes us take the next one, in either line, so two providers never get the same guest.
  -- NO KEY UPDATE, not UPDATE: a foreign-key check's KEY SHARE on the row must not make us skip it.
  -- The status test sits on the locked row so it is re-checked if the row changed while we looked.
  select v.id into v_id
  from private.call_order(q.id, p_counter_id, (select auth.uid())) o
  join app.visits v on v.id = o.visit_id
  where v.status = 'waiting'
  order by o.rank
  limit 1
  for no key update of v skip locked;

  if v_id is null then
    perform private.save_idempotent('call_next', p_idempotency_key, null);
    return null;
  end if;

  perform private.set_actor('staff', (select auth.uid()), 'call', null,
                            jsonb_strip_nulls(jsonb_build_object('counter_id', p_counter_id)));
  update app.visits
  set status = 'called', called_at = now(), call_count = call_count + 1, counter_id = p_counter_id
  where id = v_id;
  perform private.bump_queue_version((select v.queue_id from app.visits v where v.id = v_id));

  result := private.visit_row(v_id);
  perform private.save_idempotent('call_next', p_idempotency_key, to_jsonb(result));
  return result;
end $$;
comment on function api.call_next(uuid, uuid, uuid) is
  'Calls the first eligible waiting visit of the queue''s current service day, by position, to '
  'p_counter_id (or to no counter when null) and returns it, or null when nobody eligible is '
  'waiting. A walk-in that has waited longer than its quote plus queues.max_walkin_delay_minutes '
  '(counted from when it last entered the line) goes first. Eligible: unassigned or assigned to that '
  'counter or to the caller, and the service has no mapped resources or the counter (or a staff resource '
  'of the caller) is mapped to it. A provider line that pulls from a pool (queues.pulls_from) serves its '
  'own line first and falls back to the pool when nobody eligible is left. Concurrent callers always get '
  'different visits; repeating a key returns the first result, including a null one. Raises not_found for '
  'a queue or counter outside the caller''s locations or queue scope (staff or above), permission_denied '
  'without visits.call, invalid_input without a key. A visit assigned to p_counter_id is offered before unassigned ones.';

-- The staff console's read of that order.
create function api.get_call_order(p_queue_id uuid, p_counter_id uuid)
returns table (visit_id uuid, rank int)
language plpgsql stable security definer set search_path = '' as $$
declare
  q app.queues;
begin
  select * into q from app.queues where id = p_queue_id;
  if not found or not private.has_queue_access(q.org_id, q.id, 'staff') then
    raise exception 'not_found';
  end if;
  return query select o.visit_id, o.rank from private.call_order(q.id, p_counter_id, (select auth.uid())) o
  order by o.rank;
end $$;
comment on function api.get_call_order(uuid, uuid) is
  'The waiting guests of the queue (and the pool it pulls from) in the order api.call_next would call '
  'them for p_counter_id and the caller, rank 1 first; guests the caller could not be sent are left '
  'out. Staff or above of the queue. Raises not_found for a queue outside the caller''s locations or '
  'queue scope.';
revoke all on function api.get_call_order(uuid, uuid) from public, anon;
grant execute on function api.get_call_order(uuid, uuid) to authenticated, service_role;

-- Today's opening span at the location, for the console timeline (audit X-8).
create function api.get_day_hours(p_location_id uuid)
returns table (opens_minute int, closes_minute int)
language plpgsql stable security definer set search_path = '' as $$
declare
  l app.locations;
  v_day date;
begin
  select * into l from app.locations where id = p_location_id;
  if not found or not private.has_role(l.org_id, l.id, 'staff') then
    raise exception 'not_found';
  end if;
  v_day := (now() at time zone private.zone(l.tz))::date;
  return query
  with periods as (
    select e.opens, e.closes from app.hours_exceptions e
    where e.location_id = l.id and e.date = v_day and not e.closed
    union all
    select b.opens, b.closes from app.business_hours b
    where b.location_id = l.id and b.weekday = extract(dow from v_day)
      and not exists (select 1 from app.hours_exceptions e where e.location_id = l.id and e.date = v_day)
  )
  select (min(extract(epoch from p.opens) / 60))::int,
         (max(extract(epoch from p.closes) / 60 + case when p.closes <= p.opens then 1440 else 0 end))::int
  from periods p
  having count(*) > 0;
end $$;
comment on function api.get_day_hours(uuid) is
  'Minutes after local midnight of today''s first opening and last closing at the location, from its '
  'weekly hours or today''s date exception; a closing past midnight is over 1440. No row when the '
  'location has no hours for today (closed all day, or open around the clock). Staff of the '
  'location. Raises not_found for a location outside the caller''s.';
revoke all on function api.get_day_hours(uuid) from public, anon;
grant execute on function api.get_day_hours(uuid) to authenticated, service_role;
