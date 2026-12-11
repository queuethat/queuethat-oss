-- A business's own guest wording (#281), and the guest languages each location offers.
--
-- Guest pages (join, status, kiosk, TV board) render built-in strings from the web bundle. A business
-- may replace any of them, per language: {"es": {"guest-join:join.title": "Bienvenido a Gil"}}. The
-- org-wide map applies to every location; a location's own map wins key by key. Stored on the rows
-- (like status_labels), written by owners and admins through the existing update policies; the CHECK
-- is the validation. Guests get the merged map with the location (api.get_location_public), the visit
-- (api.get_visit_status) and the TV board (api.display_snapshot), and render it over the bundle for
-- the guest's language only: an English override is never shown to a Spanish guest.
--
-- The base strings and their {{placeholders}} live in the web bundle, so the editor and the renderer
-- check that an override keeps the base string's placeholders (checkGuestText in packages/domain);
-- the database checks shape, plain text, placeholder syntax and the SMS text rules. Overrides are
-- public on the business's own pages, which sit on a shared domain, so links, phone numbers, email
-- addresses and blocklisted terms are refused like in a status label.
--
-- guest_locales: the languages a location's guest pages offer; null means every guest language.

create function private.guest_languages() returns text[]
language sql immutable set search_path = '' as $$
  select array['en', 'es', 'fr', 'de', 'pt', 'zh', 'vi', 'tl', 'ar', 'pa', 'ko', 'ru']
$$;
comment on function private.guest_languages() is
  'Every language guest pages, status labels and guest wording may use, as the codes clients and templates use '
  '(zh is Simplified Chinese, pt is Brazilian Portuguese). English is the fallback for every string.';

create function private.valid_guest_text(p_text jsonb) returns boolean
language sql stable set search_path = '' as $$
  select p_text is not null and jsonb_typeof(p_text) = 'object'
    and pg_column_size(p_text) <= 65536
    and not exists (
      select 1 from jsonb_each(p_text) lang
      cross join lateral (select case when jsonb_typeof(lang.value) = 'object' then lang.value else '{}' end as map) m
      where lang.key <> all (private.guest_languages())
         or jsonb_typeof(lang.value) <> 'object'
         or (select count(*) from jsonb_object_keys(m.map)) > 400
         or exists (
           select 1 from jsonb_each(m.map) s
           cross join lateral (select s.value #>> '{}' as body,
                                      regexp_replace(s.value #>> '{}',
                                        '\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*(,\s*number\s*)?\}\}', ' ', 'g') as plain) b
           -- The folded text, with the ideographic full stop read as a dot and Arabic-Indic digits as digits,
           -- as a browser or a reader would.
           cross join lateral (select translate(private.sms_fold(b.plain), '。٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
                                                '.01234567890123456789') as fold) f
           where s.key !~ '^(guest|guest-join|guest-status|kiosk|display):[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+){0,5}$'
              or s.key ~ '[:.](__proto__|prototype|constructor)(\.|$)'
              or char_length(s.key) > 120
              or jsonb_typeof(s.value) <> 'string'
              or char_length(btrim(b.body)) not between 1 and 300
              -- Plain text on one line: no markup, no control, bidi-override or zero-width characters,
              -- braces only as {{placeholders}}.
              or b.body ~ '[<>[:cntrl:]­​-‏ -‮⁠-⁩﻿]'
              or b.plain ~ '[{}]'
              or private.sms_text_problem(f.fold) is not null
              -- Shown on public pages, so stricter than a text: anything shaped like a domain (any
              -- ending, Latin, Cyrillic or Greek letters for look-alikes) and 7+ digits however separated.
              or f.fold ~ '[a-z0-9Ͱ-ϿЀ-ӿ-]\.[a-zͰ-ϿЀ-ӿ]{2,}'
              or regexp_replace(f.fold, '[ .()/_‐-―-]', '', 'g') ~ '[0-9]{7,}'
         )
    )
$$;
comment on function private.valid_guest_text(jsonb) is
  'True for an object of language -> {"namespace:key": text}: languages from private.guest_languages(), keys of the '
  'guest, guest-join, guest-status, kiosk and display namespaces, texts of 1-300 characters on one line without '
  'angle brackets, bidi-override or zero-width characters, with braces only as {{name}} placeholders, passing the '
  'SMS text rules (no link, phone number, email or blocklisted term) and refusing anything shaped like a domain or '
  '7+ digits however separated; at most 400 keys per language and 64 KB. Whether a text keeps its base string''s placeholders is checked by '
  'clients, which hold the base strings.';

create function private.valid_guest_locales(p_locales text[]) returns boolean
language sql immutable set search_path = '' as $$
  select p_locales is null
      or (cardinality(p_locales) >= 1
          and p_locales <@ private.guest_languages()
          and cardinality(p_locales) = (select count(distinct x) from unnest(p_locales) x))
$$;
comment on function private.valid_guest_locales(text[]) is
  'True for null (every guest language) or a non-empty list of distinct codes from private.guest_languages().';

grant execute on function private.guest_languages(), private.valid_guest_text(jsonb), private.valid_guest_locales(text[])
  to authenticated, service_role;

alter table app.organizations
  add column guest_text jsonb not null default '{}'
    constraint organizations_guest_text_check check (private.valid_guest_text(guest_text));
comment on column app.organizations.guest_text is
  'The business''s own wording for guest pages, per language and "namespace:key"; every location uses it unless its own guest_text has the key.';
grant update (guest_text) on app.organizations to authenticated, service_role;

alter table app.locations
  add column guest_text jsonb not null default '{}'
    constraint locations_guest_text_check check (private.valid_guest_text(guest_text)),
  add column guest_locales text[]
    constraint locations_guest_locales_check check (private.valid_guest_locales(guest_locales));
comment on column app.locations.guest_text is
  'This location''s wording for guest pages, per language and "namespace:key"; wins over the organization''s guest_text key by key.';
comment on column app.locations.guest_locales is
  'The languages this location''s guest pages offer, from private.guest_languages(); null offers all of them.';

create function private.location_guest_text(p_location_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select coalesce(jsonb_object_agg(k.lang, coalesce(o.guest_text -> k.lang, '{}') || coalesce(l.guest_text -> k.lang, '{}')), '{}')
  from app.locations l
  join app.organizations o on o.id = l.org_id
  cross join lateral (select jsonb_object_keys(o.guest_text) as lang
                      union select jsonb_object_keys(l.guest_text)) k
  where l.id = p_location_id
$$;
comment on function private.location_guest_text(uuid) is
  'The guest wording a location''s pages show: per language, the organization''s overrides with the location''s on '
  'top (a location key wins). {} when there are none or the location does not exist. Business text only, no guest data.';
revoke all on function private.location_guest_text(uuid) from public, anon, authenticated;

-- Boards and status pages refetch when the location's wording or languages change.
-- redefines trigger note_display_change from 20261211140146_status_labels.sql
drop trigger note_display_change on app.locations;
create trigger note_display_change
  after update of name, display_names_enabled, announce_locales, announce_voice_prefs, announce_repeat, status_labels,
                  guest_text, guest_locales
  on app.locations
  for each row when (new.name is distinct from old.name
                     or new.display_names_enabled is distinct from old.display_names_enabled
                     or new.announce_locales is distinct from old.announce_locales
                     or new.announce_voice_prefs is distinct from old.announce_voice_prefs
                     or new.announce_repeat is distinct from old.announce_repeat
                     or new.status_labels is distinct from old.status_labels
                     or new.guest_text is distinct from old.guest_text
                     or new.guest_locales is distinct from old.guest_locales)
  execute function private.note_location_display_change();

-- Status labels accept every guest language, not only the first five.
-- redefines private.valid_status_labels from 20261211144139_status_label_text_guard.sql (languages now private.guest_languages())
create or replace function private.valid_status_labels(p_labels jsonb) returns boolean
language sql stable set search_path = '' as $$
  select p_labels is not null and jsonb_typeof(p_labels) = 'object'
    and pg_column_size(p_labels) <= 4096
    and not exists (
      select 1 from jsonb_each(p_labels) s
      where s.key <> all (select e::text from unnest(enum_range(null::api.visit_state)) e)
         or jsonb_typeof(s.value) <> 'object'
         or exists (
           select 1 from jsonb_each(s.value) l
           where l.key <> all (private.guest_languages())
              or jsonb_typeof(l.value) <> 'string'
              or char_length(btrim(l.value #>> '{}')) not between 1 and 40
              -- No template syntax or control characters: the label is dropped into messages.
              or (l.value #>> '{}') ~ '[{}\[\]<>[:cntrl:]]'
              -- The same text rules as an SMS template (links, phone numbers, promo terms): a label
              -- is dropped into texts sent from the shared sender, so it is refused up front.
              or private.sms_text_problem(private.sms_fold(l.value #>> '{}')) is not null
         )
    )
$$;
comment on function private.valid_status_labels(jsonb) is
  'True for an object of visit state -> {language: label}: states from api.visit_state, languages from '
  'private.guest_languages(), labels of 1-40 characters without braces, brackets, angle brackets or control characters, '
  'and passing the SMS text rules (no link, phone number, email or blocklisted term).';

-- redefines private.status_label from 20261211141456_job_visits.sql (languages now private.guest_languages())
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
  from (select case when p_lang = any (private.guest_languages()) then p_lang else 'en' end as code) lang
$$;
comment on function private.status_label(jsonb, text, text) is
  'The label of visit state p_state in language p_lang for a location whose status_labels are '
  'p_labels: the override in that language, else the built-in default in that language (English for '
  'a language without defaults), else null. Never errors. Mirrors resolveStatusLabel in packages/domain.';

-- The guest payloads carry the wording and the offered languages.
alter type api.location_public add attribute guest_text jsonb, add attribute guest_locales text[];
alter type api.visit_status add attribute guest_text jsonb, add attribute guest_locales text[];
alter type api.display_snapshot add attribute guest_text jsonb;

-- redefines api.get_location_public from 20261211174037_anonymous_tickets.sql (adds guest_text, guest_locales)
CREATE OR REPLACE FUNCTION api.get_location_public(p_location_slug text)
 RETURNS api.location_public
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l app.locations;
  result api.location_public;
begin
  select * into l from app.locations where slug = p_location_slug;
  if not found then
    select loc.* into l
    from app.slug_redirects r join app.locations loc on loc.id = r.location_id
    where r.old_slug = p_location_slug;
  end if;
  if l.id is null or private.org_pending_deletion(l.org_id) then
    raise exception 'not_found';
  end if;

  select l.id, l.name, l.slug, l.tz, l.address, l.contact,
         coalesce(array_agg(row(
           q.id, q.name, q.manual_state, r.reason is null, r.reason,
           (select count(*)::int from app.visits v where v.queue_id = q.id and v.status = 'waiting'),
           e.eta_state, e.eta_low, e.eta_high, q.pulse_id,
           array(select row(s.id, s.name, s.description)::api.public_service
                 from app.queue_services qs
                 join app.services s on s.id = qs.service_id
                 where qs.queue_id = q.id and s.active
                 order by s.sort_order, s.name),
           q.anonymous_tickets
         )::api.public_queue order by q.sort_order, q.name) filter (where q.id is not null),
         '{}'),
         l.country_code,
         (select s.turnstile_site_key from private.deployment_settings s),
         (select o.retention_days from app.organizations o where o.id = l.org_id),
         exists (select 1 from app.routing_rules rr join app.queues tq on tq.id = rr.target_queue_id and tq.archived_at is null
                 where rr.location_id = l.id and rr.active),
         (select jsonb_strip_nulls(jsonb_build_object(
                   'name', p.officer_name, 'email', p.email,
                   'phone', case when p.notice_prefs ->> 'show_phone' = 'true' then p.phone end))
          from app.org_privacy p where p.org_id = l.org_id),
         private.location_capabilities(l.id),
         private.location_guest_text(l.id),
         coalesce(l.guest_locales, private.guest_languages())
  into result
  from (select 1) one
  left join app.queues q on q.location_id = l.id and q.archived_at is null
  -- This page is the online entry point, so the hourly online ceiling counts as not accepting.
  left join lateral (
    select coalesce(private.queue_not_accepting_reason(q.id),
                    case when app.online_joins_paused_until(q) is not null then 'online_full' end) as reason
  ) r on true
  left join lateral private.queue_eta(q.id) e on true;
  return result;
end $function$;

comment on function api.get_location_public(text) is
  'Public view of a location by its slug (or a redirected old slug; slug is always the current '
  'one): name, contact, country (null when not set), and each non-archived queue with its '
  'accepting state and reason, waiting count, ETA for someone joining now, pulse topic, '
  'active services and anonymous_tickets (true: the queue issues number-only tickets, so the join '
  'form asks no name and any name sent is dropped). Reasons are those of queue_not_accepting_reason, then ''online_full'' when '
  'the queue reached its hourly online-join ceiling (join_queue would refuse it with '
  'rate_limited, DETAIL queue_total); staff can still add guests then. captcha_site_key is the '
  'Turnstile site key when online joins need a pass (api.issue_join_pass), else null. Contains '
  'no guest data. retention_days is how long the business keeps guest contact details. routing is true when the location has an active routing rule aimed at a live queue: the join page then offers a service picker and joins the location rather than a queue (api.join_queue with p_location_id). capabilities is {"<capability>": boolean} from private.location_capabilities, the one answer screens use for what the plan and setup allow (today: texting). Raises not_found for an unknown slug. privacy_contact is {name, email, phone?} of the business''s privacy officer for the guest privacy notice (phone only when the business chose to show it), or null when none is recorded. '
  'guest_text is the business''s own wording, {language: {"namespace:key": text}} (private.location_guest_text); '
  'guest_locales the languages its guest pages offer (never null).';

-- redefines private.visit_status from 20261211170156_review_request.sql (adds guest_text, guest_locales)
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
         l.status_labels,
         case when p_visit.status = 'served' and l.review_request_enabled then l.review_url end,
         private.location_guest_text(l.id),
         coalesce(l.guest_locales, private.guest_languages())
  from app.queues q
  join app.locations l on l.id = q.location_id
  left join app.counters c on c.id = p_visit.counter_id
  cross join lateral (select private.visit_position(p_visit) as n) pos
  cross join lateral private.visit_eta(p_visit.id) e
  where q.id = p_visit.queue_id
$$;
comment on function private.visit_status(app.visits) is
  'The api.visit_status a guest sees for p_visit: no guest name, contact or other guests. status_labels is the '
  'location''s state -> {language: label} overrides; review_url the location''s review link once the visit is served and '
  'the location asks for reviews (#276); guest_text the business''s own wording for guest pages '
  '(private.location_guest_text) and guest_locales the languages the location offers. Clients render the text for '
  'the guest''s language and fall back to their default text.';

-- redefines api.display_snapshot from 20261127024334_display_short_names.sql (adds guest_text)
create or replace function api.display_snapshot(p_location_id uuid) returns api.display_snapshot
language plpgsql stable security definer set search_path = '' as $$
declare
  -- How many waiting tickets the TV lists per queue, and the cap on tickets shown as called.
  c_next_up constant int := 5;
  c_now_serving constant int := 10;
  l app.locations;
  v_day date;
  result api.display_snapshot;
begin
  select * into l from app.locations where id = p_location_id;
  if not found or not (private.has_role(l.org_id, l.id, 'staff') or private.is_device(l.org_id, l.id)) then
    raise exception 'not_found';
  end if;
  v_day := private.service_day(l.id);

  result.location_id := l.id;
  result.location_name := l.name;
  result.names_enabled := l.display_names_enabled;
  result.as_of := now();
  result.guest_text := private.location_guest_text(l.id);
  select coalesce(array_agg(row(q.id, q.name, q.manual_state, ns.tickets, nu.tickets)::api.display_queue
                            order by q.sort_order, q.name, q.id), '{}')
  into result.queues
  from app.queues q
  cross join lateral (
    select coalesce(array_agg(t.ticket order by t.call_event desc nulls last, t.id), '{}') as tickets
    from (
      select v.id, lc.id as call_event,
             row(v.display_ticket, c.label,
                 case when l.display_names_enabled
                      then private.display_short_name(v.guest_name) end,
                 coalesce(lc.occurred_at, v.called_at))::api.display_ticket as ticket
      from app.visits v
      left join app.counters c on c.id = v.counter_id
      -- #529: the latest call or recall that was not undone. A recall keeps visits.called_at
      -- (the first call), so the TV keys and orders on this event instead.
      left join lateral (
        select e.id, e.occurred_at
        from app.visit_events e
        where e.visit_id = v.id and e.type in ('call', 'recall') and e.undone_by_event_id is null
        order by e.id desc
        limit 1
      ) lc on true
      where v.queue_id = q.id and v.service_day = v_day and v.status in ('called', 'serving')
      order by lc.id desc nulls last, v.id
      limit c_now_serving
    ) t
  ) ns
  cross join lateral (
    select coalesce(array_agg(t.ticket order by t.sort_key, t.id), '{}') as tickets
    from (
      select v.id, v.sort_key,
             row(v.display_ticket, null,
                 case when l.display_names_enabled
                      then private.display_short_name(v.guest_name) end,
                 null)::api.display_ticket as ticket
      from app.visits v
      where v.queue_id = q.id and v.service_day = v_day and v.status = 'waiting'
      order by v.sort_key, v.id
      limit c_next_up
    ) t
  ) nu
  where q.location_id = l.id and q.archived_at is null;

  return result;
end $$;
comment on function api.display_snapshot(uuid) is
  'What the waiting-room TV shows for the location''s current service day: per active queue, '
  'now serving (called or serving tickets, latest call first, with counter label) and the next '
  '5 waiting tickets in call order. A now-serving called_at is the time of the ticket''s latest '
  'call or recall that was not undone, so it changes on every recall and moves the ticket first. first_name is the short form of the guest name (first word and last initial, "James W.") '
  'only when the location shows names, otherwise always null; the rest of the name and every '
  'other detail of a guest is never returned. guest_text is the business''s own wording for guest pages '
  '(private.location_guest_text). Callable by staff and paired devices of that location; raises not_found for '
  'anyone else.';

notify pgrst, 'reload schema';
