-- #277 Video link when the guest is called. Advising, benefits and permit counters serve part of their
-- line by video: a service and a staff member may carry one static meeting link. The visit's link is its
-- assigned staff member's, else its service's (private.visit_video_link). It goes to the guest only while
-- they are called or being served: on the status page (api.visit_status.video_link) and in the called
-- message ({{video_link}} in an optional [segment], so nothing changes without a link). Never on the TV
-- board, kiosk or realtime payloads (I-5): only those three readers touch it.
--
-- Alternatives (rule 7): (1) a static link per service and staff member (chosen: no OAuth, any provider);
-- (2) meetings created through provider APIs (unique rooms, but OAuth per provider; revisit with #282).
-- The link is tenant data in outbound messages, so the database accepts only https links on known
-- meeting hosts plus the operator's own list (private.deployment_settings.video_link_hosts).

alter table private.deployment_settings add column video_link_hosts text[] not null default '{}';
comment on column private.deployment_settings.video_link_hosts is
  'Extra meeting hosts a video link may use, for self-hosters (a host name, or *.example.com for its subdomains).';

/** True for an https meeting link of a known form, or on a host the operator added. */
create function private.video_link_ok(p_url text) returns boolean
-- Definer only to read the operator's host list (private.deployment_settings is not readable by tenants).
language sql stable security definer set search_path = '' as $$
  -- Whole-link patterns for the built-in providers, not hosts: a known host with any path would let a
  -- redirector or a user-hosted page ride on the shared sender (same rule as private.review_url_ok).
  -- At most 300 characters, so a link adds a bounded number of SMS segments.
  with h as (select lower(substring(p_url from '^https://([A-Za-z0-9.-]+)(/|$)')) as host)
  select coalesce(
    length(p_url) <= 300 and p_url ~ '^https://[A-Za-z0-9.-]+(/[!-~]*)?$' and p_url !~ '[<>"\\]'
    and substr(p_url, 9) !~ '://' and p_url !~* '%2f%2f'
    and (p_url ~* '^https://meet\.google\.com/[a-z]{3}-[a-z]{4}-[a-z]{3}(\?[A-Za-z0-9=&_.-]{1,100})?$'
         or p_url ~* '^https://([a-z0-9-]+\.)?zoom\.us/(j|my|w|s)/[A-Za-z0-9._-]{1,100}(\?[A-Za-z0-9=&._-]{1,150})?$'
         or p_url ~* '^https://teams\.(microsoft|live)\.com/(l/meetup-join/[A-Za-z0-9%._~-]+(/[0-9]{1,5})?(\?context=[A-Za-z0-9%._~-]+)?|meet/[0-9]{6,20}(\?p=[A-Za-z0-9]{1,40})?)$'
         or p_url ~* '^https://[a-z0-9-]+\.webex\.com/(meet/[A-Za-z0-9._-]{1,100}|join/[A-Za-z0-9._-]{1,100}|[a-z0-9-]+/j\.php\?MTID=[A-Za-z0-9]{1,100})$'
         or p_url ~* '^https://whereby\.com/[a-z0-9-]{1,100}$'
         -- The operator's own hosts are trusted whole: an exact host, or *.example.com for its subdomains.
         or exists (select 1 from private.deployment_settings d, unnest(d.video_link_hosts) x
                    where h.host = lower(x)
                       or (left(x, 2) = '*.' and length(h.host) > length(x) - 1
                           and right(h.host, length(x) - 1) = lower(substr(x, 2))))),
    false)
  from h
$$;
comment on function private.video_link_ok(text) is
  'True when p_url (at most 300 printable characters, no credentials, port or nested URL) is a meeting link of a '
  'known form: Google Meet room, Zoom j/my/w/s link, Teams meetup-join or meet link, Webex meet/join/j.php link, '
  'Whereby room; or any https link on a host in private.deployment_settings.video_link_hosts. The rule for every '
  'stored and sent video link.';
revoke all on function private.video_link_ok(text) from public, anon;
grant execute on function private.video_link_ok(text) to authenticated, service_role;

alter table app.services add column video_link text;
alter table app.memberships add column video_link text;
grant update (video_link) on app.memberships to authenticated;
comment on column app.services.video_link is 'Meeting link for guests of this service, sent when called (#277).';
comment on column app.memberships.video_link is 'This staff member''s meeting link; beats the service''s for visits assigned to them (#277).';

/** Refuses a video link private.video_link_ok does not accept. */
create function private.check_video_link() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.video_link := nullif(btrim(new.video_link), '');
  if new.video_link is not null and not private.video_link_ok(new.video_link) then
    raise exception 'video_link_invalid' using errcode = 'check_violation',
      detail = 'An https meeting link on an allowed host (Google Meet, Zoom, Teams, Webex, Whereby).';
  end if;
  return new;
end $$;
comment on function private.check_video_link() is
  'BEFORE INSERT OR UPDATE OF video_link: trims the link, blank becomes null, and raises check_violation '
  'video_link_invalid for one private.video_link_ok refuses. A trigger, not a CHECK: the host list is data.';
revoke all on function private.check_video_link() from public, anon, authenticated;
create trigger check_video_link before insert or update of video_link on app.services
  for each row execute function private.check_video_link();
create trigger check_video_link before insert or update of video_link on app.memberships
  for each row execute function private.check_video_link();

/** The meeting link for p_visit: its assigned staff member's, else its service's. */
create function private.visit_video_link(p_visit app.visits) returns text
language sql stable set search_path = '' as $$
  select x.link from (
    select m.video_link as link, 1 as pri from app.memberships m
    where p_visit.assigned_staff_id is not null and m.org_id = p_visit.org_id and m.user_id = p_visit.assigned_staff_id
    union all
    select s.video_link, 2 from app.services s
    where s.id = p_visit.service_id and s.org_id = p_visit.org_id
  ) x
  where x.link is not null and private.video_link_ok(x.link)
  order by x.pri
  limit 1
$$;
comment on function private.visit_video_link(app.visits) is
  'The video meeting link for a visit: the assigned staff member''s (same org), else the service''s, else null. '
  'Re-checked with private.video_link_ok, so a host the operator removed stops being sent. Callers decide when '
  'the guest may see it (called or serving).';
revoke all on function private.visit_video_link(app.visits) from public, anon, authenticated;

-- redefines private.template_variables from 20261211170156_review_request.sql
create or replace function private.template_variables(p_trigger text) returns text[]
language sql immutable set search_path = '' as $$
  select case
    when p_trigger = 'broadcast' then array['ticket', 'eta_range']
    when p_trigger = 'help' then array['business_name', 'support_contact']
    when p_trigger = 'reply_join' then array['ticket', 'position', 'queue_name']
    when p_trigger = 'reply_verify' then array['code']
    when p_trigger = 'reply_staff' then array['reply']
    when p_trigger = 'review_request' then array['review_link', 'location_name', 'guest_first_name', 'ticket', 'unsubscribe_url']
    when p_trigger like 'reply\_%' then array[]::text[]
    when p_trigger = 'called' then
      array['guest_first_name', 'ticket', 'queue_name', 'location_name', 'counter', 'eta_range',
            'status_link', 'appointment_time', 'business_phone', 'unsubscribe_url', 'position', 'status_label',
            'video_link']
    when p_trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'removed', 'served',
                       'joined', 'no_show_warning', 'ready') then
      array['guest_first_name', 'ticket', 'queue_name', 'location_name', 'counter', 'eta_range',
            'status_link', 'appointment_time', 'business_phone', 'unsubscribe_url', 'position', 'status_label']
  end
$$;

-- The called message names the link only when there is one: the [segment] drops without it.
-- In an email it goes before the closing stop line, which stays last.
update app.notification_templates
set body = case when position(E'\n\n' in body) > 0
                then overlay(body placing v.seg || E'\n\n' from position(E'\n\n' in body) for 2)
                else body || v.seg end
from (values ('en', ' [Join the video call: {video_link}]'), ('es', ' [Entra a la videollamada: {video_link}]')) v (locale, seg)
where org_id is null and trigger = 'called' and notification_templates.locale = v.locale
  and channel in ('sms', 'email', 'push', 'telegram');

-- redefines private.sms_safe_vars from 20261211170156_review_request.sql
create or replace function private.sms_safe_vars(p_vars jsonb, p_locale text, p_org_name text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v jsonb := coalesce(p_vars, '{}'::jsonb);
  es boolean := p_locale = 'es';
  v_business text := coalesce(private.sms_safe_label(p_org_name, null), 'QueueThat');
  s text;
begin
  if v ? 'location_name' then
    v := v || jsonb_build_object('location_name', private.sms_safe_label(v ->> 'location_name', v_business));
  end if;
  if v ? 'business_name' then
    v := v || jsonb_build_object('business_name', private.sms_safe_label(v ->> 'business_name', v_business));
  end if;
  if v ? 'queue_name' then
    v := v || jsonb_build_object('queue_name',
      private.sms_safe_label(v ->> 'queue_name', case when es then 'la fila' else 'the queue' end));
  end if;
  if v ? 'counter' then
    v := v || jsonb_build_object('counter',
      private.sms_safe_label(v ->> 'counter', case when es then 'el mostrador' else 'the front desk' end));
  end if;
  if v ? 'guest_first_name' then
    v := v || jsonb_build_object('guest_first_name',
      coalesce(private.sms_term_free(private.sms_guest_name(v ->> 'guest_first_name')), case when es then 'hola' else 'there' end));
  end if;
  -- A staff answer to the guest's own text: staff_send_message refused anything that breaks the tenant-text
  -- rules, so this only catches a row queued some other way.
  if v ? 'reply' then
    v := v || jsonb_build_object('reply', coalesce(private.sms_term_free(btrim(v ->> 'reply')),
      case when es then 'Tenemos un mensaje para ti. Pregunta en el mostrador.' else 'We have a message for you. Please ask at the front desk.' end));
  end if;
  -- The location's review page: only a URL private.review_url_ok accepts, else no link at all.
  if v ? 'review_link' and not coalesce(private.review_url_ok(v ->> 'review_link'), false) then
    v := v - 'review_link';
  end if;
  -- A video meeting link (#277): only one private.video_link_ok accepts, else no link (its [segment] drops).
  if v ? 'video_link' and not coalesce(private.video_link_ok(v ->> 'video_link'), false) then
    v := v - 'video_link';
  end if;
  -- Any other tenant text (service and event names, ...) is a name too; only these system values pass as they are.
  for s in select key from jsonb_each(v) where jsonb_typeof(value) = 'string'
           and key <> all (array['location_name', 'business_name', 'queue_name', 'counter', 'guest_first_name',
                                 'business_phone', 'support_contact', 'ticket', 'position', 'eta_range', 'appointment_time',
                                 'code', 'offer_expires', 'starts_epoch', 'status_link', 'org_legal_name', 'org_postal_address',
                                 'reply', 'review_link', 'video_link'])
  loop
    v := v || jsonb_build_object(s, private.sms_safe_label(v ->> s, case when es then 'tu visita' else 'your visit' end));
  end loop;
  -- Contact details: a phone number or one plain email address, nothing else.
  if v ? 'business_phone' then
    s := btrim(v ->> 'business_phone');
    if s !~ '^\+?[0-9 ().-]{7,20}$' then
      v := v - 'business_phone';
    end if;
  end if;
  if v ? 'support_contact' then
    s := btrim(v ->> 'support_contact');
    if s !~ '^\+?[0-9 ().-]{7,20}$' and s !~ '^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63}){1,3}$' then
      v := v || jsonb_build_object('support_contact', 'support@queuethat.com');
    end if;
  end if;
  return v;
end $$;

-- redefines private.enqueue_for_event from 20261211142706_job_alerts.sql
create or replace function private.enqueue_for_event() returns trigger
language plpgsql set search_path = '' as $$
declare
  v app.visits;
  w app.visits;
  threshold int;
begin
  select * into v from app.visits where id = new.visit_id;

  if new.type in ('call', 'recall') then
    -- #277: the video link of whoever serves the visit (staff, else service); null drops the [segment].
    perform private.enqueue_notification(v, new.id, 'called', 'e' || new.id,
                                         jsonb_build_object('video_link', private.visit_video_link(v)));
  end if;

  -- The guest's own messages. enqueue_notification checks the queue's list and the guest's choice.
  if new.type = 'joined' then
    -- A booked guest (expected) has no place yet.
    if v.status = 'waiting' then
      perform private.enqueue_notification(v, new.id, 'joined', 'joined:' || v.id,
                                           jsonb_build_object('position', private.visit_position(v)));
    end if;
  elsif new.type = 'no_show_warning' then
    perform private.enqueue_notification(v, new.id, 'no_show_warning', 'no_show_warning:' || new.id);
    return null;
  elsif new.type = 'remove' then
    perform private.enqueue_notification(v, new.id, 'removed', 'removed:' || v.id);
  elsif new.type = 'complete' then
    perform private.enqueue_notification(v, new.id, 'served', 'served:' || v.id);
  elsif new.type = 'ready' then
    -- A job is ready (drop-off and pickup). Reopened and ready again messages again: one per event.
    perform private.enqueue_notification(v, new.id, 'ready', 'ready:' || new.id);
    return null;
  end if;

  -- A join only pushes others back and the joiner just saw its place; rollover ends the day.
  if new.type in ('joined', 'expire') then
    if new.type = 'joined' then
      perform private.init_notify_state(v.id);
    end if;
    return null;
  end if;

  select q.almost_up_threshold into threshold from app.queues q where q.id = v.queue_id;
  for w in
    select * from app.visits x
    where x.queue_id = v.queue_id and x.service_day = v.service_day and x.status = 'waiting'
    order by x.sort_key, x.id
    limit threshold
  loop
    perform private.enqueue_notification(w, new.id, 'almost_up', 'almost_up:' || w.id);
  end loop;

  perform private.evaluate_renotify(v.queue_id, new.id);
  return null;
end $$;

alter type api.visit_status add attribute video_link text;

-- redefines private.visit_status from 20261211180002_guest_text.sql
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
         coalesce(l.guest_locales, private.guest_languages()),
         case when p_visit.status in ('called', 'serving') then private.visit_video_link(p_visit) end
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
  '(private.location_guest_text) and guest_locales the languages the location offers; video_link the meeting link '
  '(private.visit_video_link) only while the visit is called or serving (#277). Clients render the text for '
  'the guest''s language and fall back to their default text.';

alter type api.appointment_status add attribute video boolean;

-- redefines private.appointment_status_of from 20261129091253_appointment_check_in_link.sql
create or replace function private.appointment_status_of(p_a app.appointments) returns api.appointment_status
language sql stable set search_path = '' as $$
  select row(p_a.starts_at, p_a.ends_at, p_a.status::text, s.name, l.name, l.slug,
             p_a.event_id is null and p_a.status = 'booked'
               and p_a.starts_at - now() >= make_interval(mins => coalesce(bp.min_notice_minutes, 0)),
             p_a.status::text in ('booked', 'pending_payment') and p_a.starts_at > now(),
             now(),
             case when q.kind = 'provider' then q.name end,
             nullif(btrim(o.support_contact), ''),
             private.video_link_ok(s.video_link))::api.appointment_status
  from app.services s
  join app.locations l on l.id = p_a.location_id
  join app.organizations o on o.id = p_a.org_id
  left join app.queues q on q.id = p_a.queue_id
  left join app.booking_policies bp on bp.service_id = p_a.service_id
  where s.id = p_a.service_id
$$;

comment on function api.get_appointment(text) is
  'The guest''s own appointment: times, status, service and location names, the provider line''s name when it '
  'was booked on one (provider_name, else null), the business''s support contact (contact, else null), whether '
  'it is a video appointment (video: the service has a meeting link; the link itself comes on the status page '
  'when called), whether it can still be moved or cancelled, and the server time. Never includes the guest''s '
  'contact data or staff accounts. Unknown tokens and tokens past their life (12 h after the appointment ended '
  'or was cancelled) raise the same not_found.';

notify pgrst, 'reload schema';
