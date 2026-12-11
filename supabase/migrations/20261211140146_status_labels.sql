-- Per-location status labels (#273): the words guests and staff see for each visit state.
--
-- The state machine stays fixed. A location may override the DISPLAY label of a state, per
-- language: {"called": {"en": "Your car is ready", "es": "Su coche esta listo"}}. Transitions, ETA,
-- alerts and reports keep reading the state. Stored on the location (like announce_locales), written
-- by admins through the existing locations_update policy; the CHECK is the validation.
--
-- Resolution (one rule, mirrored by resolveStatusLabel in packages/domain): the override for the
-- reader's language, else the built-in default in that language. An override in another language is
-- never shown, so a Spanish guest does not get English words because the owner only typed English.
-- Guests get the location's map in api.visit_status and render it themselves (their language is a
-- client setting); messages get the resolved text as the {{status_label}} template variable.
-- The valid state keys are the api.visit_state enum, so new states are accepted automatically.

create function private.valid_status_labels(p_labels jsonb) returns boolean
language sql stable set search_path = '' as $$
  select p_labels is not null and jsonb_typeof(p_labels) = 'object'
    and pg_column_size(p_labels) <= 4096
    and not exists (
      select 1 from jsonb_each(p_labels) s
      where s.key <> all (select e::text from unnest(enum_range(null::api.visit_state)) e)
         or jsonb_typeof(s.value) <> 'object'
         or exists (
           select 1 from jsonb_each(s.value) l
           where l.key <> all (array['en', 'es', 'fr', 'de', 'pt'])
              or jsonb_typeof(l.value) <> 'string'
              or char_length(btrim(l.value #>> '{}')) not between 1 and 40
              -- No template syntax or control characters: the label is dropped into messages.
              or (l.value #>> '{}') ~ '[{}\[\]<>[:cntrl:]]'
         )
    )
$$;
comment on function private.valid_status_labels(jsonb) is
  'True for an object of visit state -> {language: label}: states from api.visit_state, languages '
  'en/es/fr/de/pt, labels of 1-40 characters without braces, brackets, angle brackets or control characters.';

create function private.status_label(p_labels jsonb, p_state text, p_lang text) returns text
language sql stable set search_path = '' as $$
  select coalesce(
    nullif(btrim(p_labels -> p_state ->> lang.code), ''),
    (select d.label
     from (values
       ('expected', 'en', 'Booked'), ('waiting', 'en', 'Waiting'), ('called', 'en', 'Called'),
       ('serving', 'en', 'Being served'), ('served', 'en', 'Done'), ('no_show', 'en', 'Missed'),
       ('cancelled', 'en', 'Left the line'), ('removed', 'en', 'Removed'), ('expired', 'en', 'Expired'),
       ('expected', 'es', 'Reservado'), ('waiting', 'es', 'En espera'), ('called', 'es', 'Llamado'),
       ('serving', 'es', 'Siendo atendido'), ('served', 'es', 'Listo'), ('no_show', 'es', 'Ausente'),
       ('cancelled', 'es', 'Salió de la fila'), ('removed', 'es', 'Retirado'), ('expired', 'es', 'Caducado'),
       ('expected', 'de', 'Gebucht'), ('waiting', 'de', 'Wartend'), ('called', 'de', 'Aufgerufen'),
       ('serving', 'de', 'Wird bedient'), ('served', 'de', 'Erledigt'), ('no_show', 'de', 'Verpasst'),
       ('cancelled', 'de', 'Warteschlange verlassen'), ('removed', 'de', 'Entfernt'), ('expired', 'de', 'Abgelaufen'),
       ('expected', 'fr', 'Réservé'), ('waiting', 'fr', 'En attente'), ('called', 'fr', 'Appelé'),
       ('serving', 'fr', 'Pris en charge'), ('served', 'fr', 'Terminé'), ('no_show', 'fr', 'Manqué'),
       ('cancelled', 'fr', 'A quitté la file'), ('removed', 'fr', 'Retiré'), ('expired', 'fr', 'Expiré')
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
revoke all on function private.status_label(jsonb, text, text) from public, anon, authenticated;

alter table app.locations
  add column status_labels jsonb not null default '{}'
    constraint locations_status_labels_check check (private.valid_status_labels(status_labels));
comment on column app.locations.status_labels is
  'Per visit state and language, the label guests and staff see instead of the default. Display only: the state machine, ETA and alerts read the state.';

-- Boards and status pages refetch when labels change, as they do for a rename.
-- redefines trigger note_display_change from 20261030171912_announce_locales.sql
drop trigger note_display_change on app.locations;
create trigger note_display_change
  after update of name, display_names_enabled, announce_locales, announce_voice_prefs, announce_repeat, status_labels
  on app.locations
  for each row when (new.name is distinct from old.name
                     or new.display_names_enabled is distinct from old.display_names_enabled
                     or new.announce_locales is distinct from old.announce_locales
                     or new.announce_voice_prefs is distinct from old.announce_voice_prefs
                     or new.announce_repeat is distinct from old.announce_repeat
                     or new.status_labels is distinct from old.status_labels)
  execute function private.note_location_display_change();

grant execute on function private.valid_status_labels(jsonb) to authenticated, service_role;

alter type api.visit_status add attribute status_labels jsonb;

-- redefines private.visit_status from 20261130020407_visit_status_location_slug.sql
create or replace function private.visit_status(p_visit app.visits) returns api.visit_status
language sql stable set search_path = '' as $$
  select p_visit.display_ticket, p_visit.status, pos.n, pos.n - 1,
         e.eta_state, e.eta_low, e.eta_high,
         case when p_visit.status in ('called', 'serving') then c.label end,
         p_visit.call_count, p_visit.called_at, q.name, l.name, q.pulse_id,
         -- need_more_time: not when snoozing is off, and not for a waiting guest who is not yet near
         -- the front (G-4): it would move them back from a place they are nowhere near losing.
         case when q.max_snoozes = 0 or (p_visit.status = 'waiting' and pos.n > 3)
                   -- ...nor to the last guest in the line: nobody is behind to let past.
                   or (p_visit.status = 'waiting' and not exists (
                         select 1 from app.visits w
                         where w.queue_id = p_visit.queue_id and w.service_day = p_visit.service_day
                           and w.status = 'waiting' and w.id <> p_visit.id
                           and (w.sort_key, w.id) > (p_visit.sort_key, p_visit.id)))
              then array_remove(private.guest_actions(p_visit.status), 'need_more_time'::api.guest_action)
              else private.guest_actions(p_visit.status) end
         -- Joined for later (J-13): may leave before their time.
         || case when p_visit.status = 'expected' and p_visit.arrive_after is not null
                 then array['leave']::api.guest_action[] else '{}'::api.guest_action[] end
         -- Left by mistake: undo_leave for a few minutes (private.can_undo_leave).
         || case when private.can_undo_leave(p_visit)
                 then array['undo_leave']::api.guest_action[] else '{}'::api.guest_action[] end
         -- A booked guest may check themselves in from the window's start (private.check_in_open).
         || case when private.check_in_open(p_visit)
                 then array['check_in']::api.guest_action[] else '{}'::api.guest_action[] end,
         p_visit.version, now(),
         case when p_visit.status = 'called' then p_visit.grace_until end,
         case when p_visit.status = 'called' and p_visit.grace_until is not null
              then p_visit.grace_until - make_interval(secs => q.no_show_warning_seconds) end,
         case when p_visit.status in ('waiting', 'called') then greatest(q.max_snoozes - p_visit.snooze_count, 0) end,
         private.visit_on_the_way(p_visit.id, p_visit.status, p_visit.call_count),
         (select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'first_name', k.first_name)
                                    order by k.created_at, k.id), '[]')
          from app.visit_companions k where k.visit_id = p_visit.id),
         case when q.chat_enabled then (select coalesce(max(m.id), 0) from app.visit_messages m where m.visit_id = p_visit.id) end,
         (select count(*)::int from app.visit_messages m
          where m.visit_id = p_visit.id and m.sender = 'staff' and m.read_at is null),
         p_visit.arrive_after,
         private.text_consent_state(p_visit),
         -- Appointment guests only: 'late' = not checked in and already past the queue's late tolerance
         -- (checking in now puts them at the end of the line); 'moved_back' = they checked in after it and were.
         case when p_visit.scheduled_at is null then null
              when p_visit.status = 'expected'
                   and now() > p_visit.scheduled_at + make_interval(mins => q.late_tolerance_minutes) then 'late'
              when p_visit.status in ('waiting', 'called')
                   and exists (select 1 from app.visit_events e
                               where e.visit_id = p_visit.id and e.type = 'check_in'
                                 and (e.payload ->> 'late')::boolean) then 'moved_back'
         end,
         l.slug,
         l.status_labels
  from app.queues q
  join app.locations l on l.id = q.location_id
  left join app.counters c on c.id = p_visit.counter_id
  cross join lateral (select private.visit_position(p_visit) as n) pos
  cross join lateral private.visit_eta(p_visit.id) e
  where q.id = p_visit.queue_id
$$;
comment on function private.visit_status(app.visits) is
  'The api.visit_status a guest sees for p_visit: no guest name, contact or other guests. Same as before, plus '
  'status_labels: the location''s state -> {language: label} overrides (a business''s own words for each state, '
  'already public on its status pages); clients resolve the label for the guest''s language and fall back to their default text.';

-- redefines private.enqueue_notification from 20261030174915_channel_fallback.sql
create or replace function private.enqueue_notification(
  p_visit app.visits,
  p_event_id bigint,
  p_trigger text,
  p_scope text,
  p_vars jsonb default '{}'
) returns void
language sql volatile set search_path = '' as $$
  with cand as (
    select r.channel, r.ref, t.version, t.category, t.fallback_after_seconds as fb,
           t.fallback_after_seconds is not null
             and private.recipient_consented(r.channel, r.ref, p_visit, t.category) as chain_ok,
           array_position(q.channel_order, r.channel::text) as ord,
           jsonb_strip_nulls(jsonb_build_object('ticket', p_visit.display_ticket, 'counter', c.label,
                                              'status_label', private.status_label(l.status_labels, p_visit.status::text, p_visit.locale))
                             || coalesce(p_vars, '{}')) as vars
    from private.visit_recipients(p_visit, p_trigger) r
    cross join lateral private.resolve_template(p_visit.org_id, p_visit.queue_id, p_trigger,
                                                r.channel, p_visit.locale) t
    left join app.counters c on c.id = p_visit.counter_id
    left join app.queues q on q.id = p_visit.queue_id
    left join app.locations l on l.id = q.location_id
    -- The guest's alert choice: a trigger they switched off is never queued.
    where p_trigger = any (private.visit_alert_triggers(p_visit.id))
  ), ranked as (
    select cand.*, gen_random_uuid() as nid,
           case when chain_ok then row_number() over (partition by chain_ok order by ord nulls last, channel) end as rn
    from cand
  )
  insert into app.notifications (id, org_id, visit_id, event_id, channel, recipient_ref, template_key,
                                 template_version, category, vars, dedupe_key, chain_id, fallback_at)
  select k.nid, p_visit.org_id, p_visit.id, p_event_id, k.channel, k.ref, p_trigger, k.version, k.category,
         k.vars, concat_ws(':', p_scope, k.channel, k.ref),
         case when k.chain_ok then k.nid end,
         case when k.chain_ok then now() + make_interval(secs => k.fb) end
  from ranked k
  -- A chained template sends on its first consented channel only; the rest wait as fallbacks.
  where k.fb is null or (k.chain_ok and k.rn = 1)
  on conflict (dedupe_key) do nothing
$$;
-- {{status_label}}: the location's label for the visit's state, in the guest's language.
-- redefines private.template_variables from 20261101225212_phone_verification.sql
create or replace function private.template_variables(p_trigger text) returns text[]
language sql immutable set search_path = '' as $$
  select case
    when p_trigger = 'broadcast' then array['ticket', 'eta_range']
    when p_trigger = 'help' then array['business_name', 'support_contact']
    when p_trigger = 'reply_join' then array['ticket', 'position', 'queue_name']
    when p_trigger = 'reply_verify' then array['code']
    when p_trigger like 'reply\_%' then array[]::text[]
    when p_trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'removed', 'served',
                       'joined', 'no_show_warning') then
      array['guest_first_name', 'ticket', 'queue_name', 'location_name', 'counter', 'eta_range',
            'status_link', 'appointment_time', 'business_phone', 'unsubscribe_url', 'position', 'status_label']
  end
$$;

-- A label is tenant text too: it must not spell a link next to template text ("{{status_label}}.com").
-- redefines private.sms_guard from 20261108005646_sms_safe_names.sql
create or replace function private.sms_guard(p_org_id uuid, p_locale text, p_trigger text, p_body text) returns void
language plpgsql stable set search_path = '' as $$
declare
  v_plain text := private.sms_fold(p_body);
  v_problem text;
  v_name text;
  v_n int;
begin
  if length(coalesce(p_body, '')) > 1000 then
    raise exception 'template_guard' using detail = 'length';
  end if;
  -- {status_link} is the one link a text may carry; any other address or link variable is refused.
  v_plain := regexp_replace(v_plain, '\{\{\s*status_link\s*\}\}|\{status_link\}', '', 'g');
  v_problem := private.sms_text_problem(v_plain);
  if v_problem is not null then
    raise exception 'template_guard' using detail = v_problem;
  end if;
  if v_plain ~ '\{\{?\s*unsubscribe_url' then
    raise exception 'template_guard' using detail = 'unsubscribe_url';
  end if;
  -- A name must stand alone: next to a letter, digit, dot or another placeholder it could spell a link
  -- ("{{location_name}}.com/deal"). A sentence-ending dot is fine.
  foreach v_name in array array['guest_first_name', 'location_name', 'queue_name', 'counter', 'service', 'event_title', 'business_name', 'status_label'] loop
    if v_plain ~ ('([a-z0-9.}]\{\{?' || v_name || '|' || v_name || '\}\}?([a-z0-9{]|\.[a-z0-9]))') then
      raise exception 'template_guard' using detail = v_name;
    end if;
  end loop;

  select c.segments into v_n from private.sms_compose(p_org_id, p_locale, p_trigger, p_body, '{}') c;
  if v_n > 3 then
    raise exception 'template_guard' using detail = v_n || ' segments';
  end if;
end $$;

notify pgrst, 'reload schema';
