-- #280 (docs/architecture/adr/0013-skills-call-next.md): staff and counters serve chosen services,
-- and Call next can work across every line of the location for the person calling.
--
-- Interface: api.call_next gains a defaulted p_mode ('queue' = today, 'for_me' = every line the
-- caller can reach at the queue's location). No new write RPC. api.service_target_stats is a new
-- read for the reports page: no existing report groups by service.
--
-- redefines private.visit_eligible from 20261030071042_operator_switch.sql
-- redefines private.call_order from 20261129083658_call_order.sql
-- redefines api.call_next from 20261129083658_call_order.sql

------------------------------------------------------------------------------------------------
-- Skills: the services a counter or staff resource serves (none listed = every service)
------------------------------------------------------------------------------------------------

create table app.resource_skills (
  org_id uuid not null,
  location_id uuid not null,
  counter_id uuid not null,
  service_id uuid not null,
  created_at timestamptz not null default now(),
  primary key (counter_id, service_id),
  foreign key (org_id, location_id, counter_id) references app.counters (org_id, location_id, id) on delete cascade,
  foreign key (org_id, location_id, service_id) references app.services (org_id, location_id, id) on delete cascade
);
create index resource_skills_service_idx on app.resource_skills (service_id);
comment on table app.resource_skills is
  'The services a counter or staff resource serves. A resource with no rows serves every service. '
  'Independent of app.service_resources (who may serve a service): a guest is offered only when both allow it.';

create trigger forbid_org_change before update on app.resource_skills
  for each row execute function private.forbid_org_change();
create trigger audit_row after insert or update or delete on app.resource_skills
  for each row execute function private.audit_row();

alter table app.resource_skills enable row level security;
create policy resource_skills_select on app.resource_skills for select to authenticated
  using ((select private.has_role(org_id, location_id, 'staff'))
         or (select private.is_device(org_id, location_id)));
create policy resource_skills_insert on app.resource_skills for insert to authenticated
  with check ((select private.has_role(org_id, location_id, 'manager')));
create policy resource_skills_update on app.resource_skills for update to authenticated
  using ((select private.has_role(org_id, location_id, 'manager')))
  with check ((select private.has_role(org_id, location_id, 'manager')));
create policy resource_skills_delete on app.resource_skills for delete to authenticated
  using ((select private.has_role(org_id, location_id, 'manager')));
grant select, insert, update, delete on app.resource_skills to authenticated;
grant all on app.resource_skills to service_role;

alter table app.services
  add column target_wait_minutes int check (target_wait_minutes between 1 and 1440);
comment on column app.services.target_wait_minutes is
  'Optional target wait in minutes. Call next for me favours guests furthest past it; the console '
  'marks guests over it and reports show the share called within it. Null = no target.';

------------------------------------------------------------------------------------------------
-- Eligibility: the one rule, now also honouring skills
------------------------------------------------------------------------------------------------

create or replace function private.visit_eligible(
  p_service_id uuid,
  p_assigned_counter_id uuid,
  p_assigned_staff_id uuid,
  p_counter_id uuid,
  p_actor uuid
) returns boolean
language sql stable set search_path = '' as $$
  select
    -- Assignment: unassigned, or assigned to this counter, or assigned to this person.
    ((p_assigned_counter_id is null and p_assigned_staff_id is null)
      or p_assigned_counter_id = p_counter_id
      or p_assigned_staff_id = private.effective_user(p_actor))
    -- Mapping: a service with no mapped resources is served by anyone.
    and (p_service_id is null
      or not exists (select 1 from app.service_resources sr where sr.service_id = p_service_id)
      or exists (
        select 1
        from app.service_resources sr
        join app.counters c on c.id = sr.counter_id and c.active and c.archived_at is null
        where sr.service_id = p_service_id
          and (sr.counter_id = p_counter_id
               or (c.kind = 'staff' and c.member_user_id = private.effective_user(p_actor)))))
    -- Skills (#280): the counter and the caller's own staff resource at the service's location
    -- each serve every service unless they list skills, and then only those.
    and (p_service_id is null
      or not exists (
        select 1
        from app.services s
        join app.counters r
          on r.org_id = s.org_id and r.location_id = s.location_id and r.active and r.archived_at is null
         and (r.id = p_counter_id
              or (r.kind = 'staff' and r.member_user_id = private.effective_user(p_actor)))
        where s.id = p_service_id
          and exists (select 1 from app.resource_skills k where k.counter_id = r.id)
          and not exists (select 1 from app.resource_skills k
                          where k.counter_id = r.id and k.service_id = p_service_id)))
$$;
comment on function private.visit_eligible(uuid, uuid, uuid, uuid, uuid) is
  'Whether a waiting visit may be offered to p_actor serving at p_counter_id: it is unassigned or '
  'assigned to that counter or person; its service has no mapped resources or p_counter_id (or '
  'a staff resource of p_actor) is one of them; and neither p_counter_id nor p_actor''s staff '
  'resource at that location lists skills that leave the service out. p_actor is the person acting, '
  'so the signed-in tablet account stands for the working operator. The single owner of this rule; '
  'call_next filters with it and transition_visit uses it to flag overrides.';

------------------------------------------------------------------------------------------------
-- When a waiting guest last entered the line (one owner for call_order and call_next)
------------------------------------------------------------------------------------------------

create function private.waiting_since(p_visit_id uuid, p_joined_at timestamptz)
returns timestamptz
language sql stable set search_path = '' as $$
  select greatest(p_joined_at, coalesce((select max(e.occurred_at) from app.visit_events e
                                         where e.visit_id = p_visit_id and e.to_status = 'waiting'
                                           and e.type in ('requeue', 'snoozed', 'moved', 'reinstate', 'undo', 'transferred')),
                                        p_joined_at))
$$;
comment on function private.waiting_since(uuid, timestamptz) is
  'When the visit last entered the waiting line: its join, or a later requeue, snooze, move, '
  'reinstatement, undo or transfer back to waiting. Waits are counted from here.';
revoke all on function private.waiting_since(uuid, timestamptz) from public, anon, authenticated;

create or replace function private.call_order(p_queue_id uuid, p_counter_id uuid, p_user_id uuid)
returns table (visit_id uuid, rank int)
language sql stable set search_path = '' as $$
  select v.id,
         (row_number() over (
            order by (s.id = q.id) desc,
                     coalesce(v.assigned_counter_id = p_counter_id, false) desc,
                     (v.scheduled_at is null
                      and now() > private.waiting_since(v.id, v.joined_at)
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

------------------------------------------------------------------------------------------------
-- call_next with a mode
------------------------------------------------------------------------------------------------

drop function api.call_next(uuid, uuid, uuid);
create function api.call_next(p_queue_id uuid, p_counter_id uuid, p_idempotency_key uuid,
                              p_mode text default 'queue')
returns api.visit_row
language plpgsql volatile security definer set search_path = '' as $$
declare
  q app.queues;
  claim record;
  v_id uuid;
  result api.visit_row;
begin
  if p_idempotency_key is null or p_mode is null or p_mode not in ('queue', 'for_me') then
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

  -- Who is next comes from private.call_order, the one place that ranks a waiting line (own line
  -- first, then the pool it pulls from). SKIP LOCKED: a concurrent caller holding the first eligible
  -- visit makes us take the next one, so two providers never get the same guest.
  -- NO KEY UPDATE, not UPDATE: a foreign-key check's KEY SHARE on the row must not make us skip it.
  -- The status test sits on the locked row so it is re-checked if the row changed while we looked.
  if p_mode = 'queue' then
    select v.id into v_id
    from private.call_order(q.id, p_counter_id, (select auth.uid())) o
    join app.visits v on v.id = o.visit_id
    where v.status = 'waiting'
    order by o.rank
    limit 1
    for no key update of v skip locked;
  else
    -- for_me: every line of the location the caller can reach. Each line keeps its own order
    -- (rank); among the lines' next guests the one furthest past its service's target wait goes
    -- first, a priority class counting as extra wait, then whoever entered the line first.
    select v.id into v_id
    from (
      select o.visit_id, min(o.rank) as rank
      from app.queues l
      cross join lateral private.call_order(l.id, p_counter_id, (select auth.uid())) o
      where l.org_id = q.org_id and l.location_id = q.location_id and l.archived_at is null
        and private.has_queue_access(l.org_id, l.id, 'staff')
      group by o.visit_id
    ) c
    join app.visits v on v.id = c.visit_id
    left join app.services s on s.id = v.service_id
    left join app.priority_classes pc on pc.id = v.priority_class_id
    where v.status = 'waiting'
    order by c.rank,
             extract(epoch from now() - greatest(private.waiting_since(v.id, v.joined_at),
                                                 coalesce(v.scheduled_at, '-infinity'))) / 60
               + coalesce(pc.offset_minutes, 0) - coalesce(s.target_wait_minutes, 0) desc,
             private.waiting_since(v.id, v.joined_at), v.id
    limit 1
    for no key update of v skip locked;
  end if;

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
comment on function api.call_next(uuid, uuid, uuid, text) is
  'Calls the first eligible waiting visit of the queue''s current service day, by position, to '
  'p_counter_id (or to no counter when null) and returns it, or null when nobody eligible is '
  'waiting. A walk-in that has waited longer than its quote plus queues.max_walkin_delay_minutes '
  '(counted from when it last entered the line) goes first. Eligible: unassigned or assigned to that '
  'counter or to the caller; the service has no mapped resources or the counter (or a staff resource '
  'of the caller) is mapped to it; and the counter and the caller''s staff resource either list no '
  'skills or list the service. A provider line that pulls from a pool (queues.pulls_from) serves its '
  'own line first and falls back to the pool when nobody eligible is left. p_mode ''for_me'' looks at '
  'every non-archived line of the queue''s location the caller can reach instead: each line''s own '
  'next eligible guest is a candidate, and the one furthest past its service''s target wait '
  '(services.target_wait_minutes, none = 0; a priority class adds its offset) is called, ties to who '
  'entered the line first. Concurrent callers always get different visits; repeating a key returns '
  'the first result, including a null one. Raises not_found for a queue or counter outside the '
  'caller''s locations or queue scope (staff or above), permission_denied without visits.call, '
  'invalid_input without a key or with another p_mode.';
revoke all on function api.call_next(uuid, uuid, uuid, text) from public, anon;
grant execute on function api.call_next(uuid, uuid, uuid, text) to authenticated, service_role;

------------------------------------------------------------------------------------------------
-- Reports: share called within target, per service
------------------------------------------------------------------------------------------------

create function api.service_target_stats(p_location_id uuid, p_from date, p_to date)
returns table (service_id uuid, target_wait_minutes int, called int, within_target int,
               within_target_rate numeric)
language plpgsql stable security definer set search_path = '' as $$
begin
  perform private.analytics_tz(p_location_id, p_from, p_to, 'day');
  return query
  select s.id, s.target_wait_minutes,
         (count(v.id))::int,
         (count(v.id) filter (where v.called_at - v.joined_at <= make_interval(mins => s.target_wait_minutes)))::int,
         round((count(v.id) filter (where v.called_at - v.joined_at <= make_interval(mins => s.target_wait_minutes)))::numeric
               / nullif(count(v.id), 0), 4)::numeric(5, 4)
  from app.services s
  join app.visits v
    on v.service_id = s.id and v.location_id = p_location_id
   and v.service_day between p_from and p_to and v.called_at is not null
  where s.location_id = p_location_id and s.target_wait_minutes is not null
  group by s.id, s.target_wait_minutes
  order by s.id;
end $$;
comment on function api.service_target_stats(uuid, date, date) is
  'Per service with a target wait, over the location''s service days p_from..p_to: guests called, '
  'how many were called within the target (called_at minus joined_at), and that share. Services '
  'without a target or without called guests are left out. Managers and above of the location; '
  'range at most 400 days. Raises not_found outside the caller''s locations, permission_denied below '
  'manager, invalid_input for a bad range.';
revoke all on function api.service_target_stats(uuid, date, date) from public, anon;
grant execute on function api.service_target_stats(uuid, date, date) to authenticated, service_role;
