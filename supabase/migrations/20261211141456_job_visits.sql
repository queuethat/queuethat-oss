-- #274: drop-off and pickup jobs (the enum values arrived in the previous migration) (docs/architecture/adr/0012-job-visits.md).
--
-- A queue's kind can be 'jobs'. A jobs line holds visits that are handed in, worked on and collected:
--   dropped_off -> (work) -> in_progress -> (ready) -> ready -> (pickup) -> served
-- with cancel/remove from any of the three and expire reserved for the system. The three job
-- states are not 'waiting', so queue position, ETA, capacity, call_next, the no-show sweep and the
-- day rollover never see a job: every rule that scans waiting visits excludes them by construction.
-- Only staff add jobs; the accepting predicate answers 'closed' to everyone else (I-8).

------------------------------------------------------------------------------------------------
-- Queue kind
------------------------------------------------------------------------------------------------

-- app.queues.kind is text ('general' | 'provider' | 'pool', from the shared-line work); jobs joins them.
alter table app.queues drop constraint queues_kind_check;
alter table app.queues add constraint queues_kind_check
  check (kind in ('general', 'provider', 'pool', 'jobs'));
comment on column app.queues.kind is
  'general (walk-in line), provider, pool, or jobs (drop-off and pickup). A line that has had a '
  'visit cannot change to or from jobs.';

create function private.guard_queue_kind() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.kind is distinct from old.kind and 'jobs' in (new.kind, old.kind)
     and (exists (select 1 from app.visits v where v.queue_id = old.id)
          or exists (select 1 from app.appointments a where a.queue_id = old.id)) then
    raise exception 'queue_kind_locked'
      using detail = 'a line that has had visits or bookings keeps its kind; make a new line instead';
  end if;
  return new;
end $$;
revoke all on function private.guard_queue_kind() from public, anon, authenticated;
create trigger guard_queue_kind before update of kind on app.queues
  for each row execute function private.guard_queue_kind();

-- Appointments become 'expected' visits, which a jobs line never holds (guard_visit below), so a
-- booking cannot target one. Services of a jobs line are for drop-offs only.
create function private.guard_booking_not_jobs() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from app.queues q where q.id = new.queue_id and q.kind = 'jobs') then
    raise exception 'invalid_input' using detail = 'a jobs line takes drop-offs, not appointments';
  end if;
  return new;
end $$;
revoke all on function private.guard_booking_not_jobs() from public, anon, authenticated;
create trigger guard_booking_not_jobs before insert on app.appointments
  for each row execute function private.guard_booking_not_jobs();

------------------------------------------------------------------------------------------------
-- State machine rows
------------------------------------------------------------------------------------------------

insert into app.visit_transitions (from_status, action, to_status) values
  ('dropped_off', 'work',   'in_progress'),
  ('dropped_off', 'ready',  'ready'),
  ('in_progress', 'ready',  'ready'),
  ('ready',       'reopen', 'in_progress'),
  ('ready',       'pickup', 'served'),
  ('dropped_off', 'cancel', 'cancelled'),
  ('in_progress', 'cancel', 'cancelled'),
  ('ready',       'cancel', 'cancelled'),
  ('dropped_off', 'remove', 'removed'),
  ('in_progress', 'remove', 'removed'),
  ('ready',       'remove', 'removed'),
  ('dropped_off', 'expire', 'expired'),
  ('in_progress', 'expire', 'expired'),
  ('ready',       'expire', 'expired');

------------------------------------------------------------------------------------------------
-- Accepting predicate: a jobs line takes drop-offs from staff only
------------------------------------------------------------------------------------------------

-- redefines private.queue_not_accepting_reason from 20261025002300_org_status_enforcement.sql
create or replace function private.queue_not_accepting_reason(p_queue_id uuid, p_at timestamptz default now())
returns text
language sql stable set search_path = '' as $$
  select case
    when o.status <> 'active' then 'org_suspended'
    when q.archived_at is not null or q.manual_state = 'closed' then 'closed'
    when q.manual_state = 'paused' then 'paused'
    when not private.within_hours(q.location_id, p_at) then 'outside_hours'
    when q.capacity is not null
         and (select count(*) from app.visits v where v.queue_id = q.id and v.status = 'waiting')
             >= q.capacity then 'full'
    -- A job is a hand-over at the counter: guests, kiosks and bots see a closed line.
    when q.kind = 'jobs' and not private.has_queue_access(q.org_id, q.id, 'staff') then 'closed'
  end
  from app.queues q
  join app.organizations o on o.id = q.org_id
  where q.id = p_queue_id
$$;
comment on function private.queue_not_accepting_reason(uuid, timestamptz) is
  'Why the queue takes no joins at p_at: ''org_suspended'' (the org is not active), ''closed'' '
  '(closed or archived), ''paused'', ''outside_hours'' or ''full'' (waiting count at capacity), '
  'checked in that order, then ''closed'' for a jobs line when the caller is not staff with access to '
  'the line; null when it accepts, or when the queue does not exist. The only accepting rule; '
  'public_queue and queue_row report it as not_accepting_reason.';

------------------------------------------------------------------------------------------------
-- Guard: a visit in a jobs line starts dropped off, never waiting or expected
------------------------------------------------------------------------------------------------

-- redefines private.guard_visit from 20261030181012_journeys.sql
create or replace function private.guard_visit() returns trigger
language plpgsql set search_path = '' as $$
declare
  act text := private.current_action();
  target api.visit_state;
  blocked text;
  jobs_line boolean;
begin
  if nullif(current_setting('app.actor_kind', true), '') is null then
    raise exception 'missing_actor_context'
      using hint = 'Visits change only through api.* functions, which call private.set_actor().';
  end if;

  -- Staff and devices need an active org, and staff need membership or an 'act' grant. Guests and
  -- the system are not checked here.
  if current_setting('app.actor_kind') in ('staff', 'device') then
    blocked := private.write_blocked_reason(new.org_id, current_setting('app.actor_kind'),
                                            nullif(current_setting('app.actor_id', true), '')::uuid);
    if blocked is not null then
      raise exception '%', blocked using errcode = '42501';
    end if;
  end if;

  if tg_op = 'INSERT' then
    select q.kind = 'jobs' into jobs_line from app.queues q where q.id = new.queue_id;
    if jobs_line then
      if new.status = 'waiting' then
        new.status := 'dropped_off';
      end if;
      if new.status <> 'dropped_off' then
        raise exception 'illegal_transition' using detail = format('a job cannot start as %s', new.status);
      end if;
    elsif new.status not in ('waiting', 'expected') then
      raise exception 'illegal_transition' using detail = format('a visit cannot start as %s', new.status);
    end if;
    new.version := 0;
    return new;
  end if;

  if new.org_id is distinct from old.org_id or new.id is distinct from old.id
     or new.guest_token_hash is distinct from old.guest_token_hash then
    raise exception 'immutable_column' using errcode = '42501';
  end if;

  -- A visit never moves between a jobs line and another kind (transfer, journey step, move).
  if new.queue_id is distinct from old.queue_id
     and exists (select 1 from app.queues q where q.id in (old.queue_id, new.queue_id) and q.kind = 'jobs') then
    raise exception 'illegal_transition' using detail = 'a visit cannot move into or out of a jobs line';
  end if;

  -- Undo is validated by api.undo_event (V3), which restores the previous status.
  if act = 'undo' then
    new.version := old.version + 1;
    return new;
  end if;

  if act is not null and act = any (enum_range(null::api.visit_action)::text[]) then
    select t.to_status into target
    from app.visit_transitions t
    where t.from_status = old.status and t.action::text = act;
    if target is null or target <> new.status then
      raise exception 'illegal_transition'
        using detail = format('%s -> %s via %s', old.status, new.status, act);
    end if;
  elsif new.status is distinct from old.status
        and not (act = 'transferred' and old.status = 'serving' and new.status = 'waiting'
                 and new.journey_id is not null and new.queue_id is distinct from old.queue_id) then
    raise exception 'illegal_transition'
      using detail = format('%s -> %s without an action', old.status, new.status);
  end if;

  new.version := old.version + 1;
  return new;
end $$;

------------------------------------------------------------------------------------------------
-- Built-in labels for the job states (renamable per location, #273)
------------------------------------------------------------------------------------------------

-- redefines private.status_label from 20261211140146_status_labels.sql
create or replace function private.status_label(p_labels jsonb, p_state text, p_lang text) returns text
language sql stable set search_path = '' as $$
  select coalesce(
    nullif(btrim(p_labels -> p_state ->> lang.code), ''),
    (select d.label
     from (values
       ('expected', 'en', 'Booked'), ('waiting', 'en', 'Waiting'), ('called', 'en', 'Called'),
       ('serving', 'en', 'Being served'), ('served', 'en', 'Done'), ('no_show', 'en', 'Missed'),
       ('cancelled', 'en', 'Left the line'), ('removed', 'en', 'Removed'), ('expired', 'en', 'Expired'), ('dropped_off', 'en', 'Dropped off'), ('in_progress', 'en', 'In progress'), ('ready', 'en', 'Ready'),
       ('expected', 'es', 'Reservado'), ('waiting', 'es', 'En espera'), ('called', 'es', 'Llamado'),
       ('serving', 'es', 'Siendo atendido'), ('served', 'es', 'Listo'), ('no_show', 'es', 'Ausente'),
       ('cancelled', 'es', 'Salió de la fila'), ('removed', 'es', 'Retirado'), ('expired', 'es', 'Caducado'), ('dropped_off', 'es', 'Entregado'), ('in_progress', 'es', 'En curso'), ('ready', 'es', 'Listo'),
       ('expected', 'de', 'Gebucht'), ('waiting', 'de', 'Wartend'), ('called', 'de', 'Aufgerufen'),
       ('serving', 'de', 'Wird bedient'), ('served', 'de', 'Erledigt'), ('no_show', 'de', 'Verpasst'),
       ('cancelled', 'de', 'Warteschlange verlassen'), ('removed', 'de', 'Entfernt'), ('expired', 'de', 'Abgelaufen'), ('dropped_off', 'de', 'Abgegeben'), ('in_progress', 'de', 'In Arbeit'), ('ready', 'de', 'Fertig'),
       ('expected', 'fr', 'Réservé'), ('waiting', 'fr', 'En attente'), ('called', 'fr', 'Appelé'),
       ('serving', 'fr', 'Pris en charge'), ('served', 'fr', 'Terminé'), ('no_show', 'fr', 'Manqué'),
       ('cancelled', 'fr', 'A quitté la file'), ('removed', 'fr', 'Retiré'), ('expired', 'fr', 'Expiré'), ('dropped_off', 'fr', 'Déposé'), ('in_progress', 'fr', 'En cours'), ('ready', 'fr', 'Prêt')
     ) d (state, lang, label)
     where d.state = p_state and d.lang = lang.code),
    (select d.label from (values ('called', 'Called'), ('waiting', 'Waiting'), ('serving', 'Being served'),
       ('served', 'Done')) d (state, label) where d.state = p_state))
  from (select case when p_lang in ('en', 'es', 'fr', 'de', 'pt') then p_lang else 'en' end as code) lang
$$;
comment on function private.status_label(jsonb, text, text) is
  'The label of visit state p_state in language p_lang for a location whose status_labels are '
  'p_labels: the override in that language, else the built-in default in that language (English for '
  'a language without defaults), else null. Never errors. Mirrors resolveStatusLabel in packages/domain.';
