-- #276 Ask for a review after the visit, ungated: every served guest at a location that turns it on
-- gets the same message with the location's review link, after a delay, at most once per guest per
-- location in 30 days. No rating is read anywhere on this path (Google forbids review gating).
--
-- Alternatives: (1) an outbox message after served (chosen): consent, quiet hours (deferred, never
-- dropped), suppression and the per-address cap come with it; (2) the link only on the status page:
-- free, but most guests have closed the tab. The status page shows the same link as well.
--
-- The link is tenant data that goes out by SMS and email, so the database accepts only https URLs on
-- known review hosts (private.review_url_ok); anything else is refused at save and dropped at send.

/** True for an https link to a review page a message may carry. */
create function private.review_url_ok(p_url text) returns boolean
language sql immutable set search_path = '' as $$
  -- Whole-link patterns, not hosts: a known host with any path would let a redirect or a lookalike
  -- path ride on the shared sender (google.com/url?q=, /amp/s/, facebook.com/l.php). Printable ASCII only.
  select p_url is not null and length(p_url) <= 500 and p_url ~ '^[!-~]+$'
     and (p_url ~ '^https://search\.google\.com/local/writereview\?placeid=[A-Za-z0-9_-]{1,255}$'
       or p_url ~ '^https://g\.page/r/[A-Za-z0-9_-]{1,200}(/review)?$'
       or p_url ~ '^https://maps\.app\.goo\.gl/[A-Za-z0-9]{1,100}$'
       or p_url ~ '^https://(www\.)?google\.com/maps/place/[A-Za-z0-9_%+.,@!:=/-]{1,255}$'
       or p_url ~ '^https://(www\.)?yelp\.com/(biz|writeareview/biz)/[A-Za-z0-9_-]{1,200}$'
       or p_url ~ '^https://(www\.)?facebook\.com/[A-Za-z0-9.]{1,100}/reviews/?$'
       or p_url ~ '^https://(www\.)?tripadvisor\.com/UserReviewEdit-[A-Za-z0-9_-]{1,200}\.html$'
       or p_url ~ '^https://(www\.)?trustpilot\.com/evaluate/[a-z0-9.-]{1,200}$')
$$;
comment on function private.review_url_ok(text) is
  'True when p_url is an https review-page link of a known form (at most 500 printable ASCII characters): a Google '
  'write-review, g.page, Maps short or Maps place link, a Yelp business, Facebook reviews, Tripadvisor review or '
  'Trustpilot evaluate page. Redirectors and other paths on those hosts are refused. The rule for '
  'app.locations.review_url and the review_link variable.';
revoke all on function private.review_url_ok(text) from public, anon;
grant execute on function private.review_url_ok(text) to authenticated, service_role;

alter table app.locations
  add column review_request_enabled boolean not null default false,
  add column review_url text check (review_url is null or private.review_url_ok(review_url)),
  add column review_delay_minutes int not null default 30 check (review_delay_minutes between 5 and 240),
  add constraint locations_review_request_needs_url check (not review_request_enabled or review_url is not null);
comment on column app.locations.review_request_enabled is
  'Send every served guest one message asking for a review (ungated), review_delay_minutes after service.';
comment on column app.locations.review_url is 'The location''s review page; private.review_url_ok decides what is accepted.';

alter table app.notification_templates drop constraint notification_templates_trigger_check;
alter table app.notification_templates add constraint notification_templates_trigger_check
  check (trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'broadcast', 'removed',
    'served', 'help', 'support.break_glass', 'org.ownership_transferred', 'appointment_reminder',
    'appointment_confirmed', 'joined', 'no_show_warning', 'event_cancelled', 'slot_offer', 'reply_confirmed',
    'reply_left', 'reply_commands', 'reply_multiple', 'reply_join', 'reply_join_closed', 'usage_alert',
    'broadcast_marketing', 'report_summary', 'credit_low', 'receipt', 'reply_verify', 'payment_failed',
    'payment_grace_ending', 'support_request', 'support_confirmation', 'appointment_expired',
    'reply_confirm_number', 'sms_paused', 'sms_paused_operator', 'sms_warning_operator', 'sms_digest_operator',
    'incident_notice', 'incident_reported_operator', 'guest_incident_notice', 'waiver_records_expiring',
    'member_verify', 'webhook_disabled', 'price_change', 'staff_joined', 'staff_arrived', 'staff_replied',
    'ready', 'reply_staff', 'review_request'));

-- redefines private.template_variables from 20261211151451_sms_replies_to_chat.sql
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
    when p_trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'removed', 'served',
                       'joined', 'no_show_warning', 'ready') then
      array['guest_first_name', 'ticket', 'queue_name', 'location_name', 'counter', 'eta_range',
            'status_link', 'appointment_time', 'business_phone', 'unsubscribe_url', 'position', 'status_label']
  end
$$;

insert into app.notification_templates (trigger, channel, locale, subject, body) values
  ('review_request', 'sms', 'en', null, 'Thanks for visiting {{location_name}}! If you have a minute, please leave us a review: {review_link}'),
  -- SMS defaults stay plain ASCII (GSM-7), like the other Spanish texts.
  ('review_request', 'sms', 'es', null, 'Gracias por visitar {{location_name}}. Si tienes un minuto, dejanos una resena: {review_link}'),
  ('review_request', 'email', 'en', 'How was your visit?',
   E'Thanks for visiting {{location_name}}! If you have a minute, please leave us a review: {review_link}\n\n[Not you, or no longer want these? Stop these emails: {unsubscribe_url}]'),
  ('review_request', 'email', 'es', '¿Qué tal tu visita?',
   E'Gracias por visitar {{location_name}}. Si tienes un minuto, déjanos una reseña: {review_link}\n\n[¿No eres tú o ya no quieres estos mensajes? Darte de baja: {unsubscribe_url}]');

-- redefines private.sms_safe_vars from 20261211151451_sms_replies_to_chat.sql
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
  -- Any other tenant text (service and event names, ...) is a name too; only these system values pass as they are.
  for s in select key from jsonb_each(v) where jsonb_typeof(value) = 'string'
           and key <> all (array['location_name', 'business_name', 'queue_name', 'counter', 'guest_first_name',
                                 'business_phone', 'support_contact', 'ticket', 'position', 'eta_range', 'appointment_time',
                                 'code', 'offer_expires', 'starts_epoch', 'status_link', 'org_legal_name', 'org_postal_address',
                                 'reply', 'review_link'])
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

/** After a visit is served: one review request, delayed, on the guest's first consented channel. */
create function private.enqueue_review_request() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  l app.locations;
  r record;
begin
  select * into l from app.locations where id = new.location_id;
  if not l.review_request_enabled or l.review_url is null or new.anonymized_at is not null then
    return null;
  end if;
  -- A guest who switched every alert off gets no review request either.
  if exists (select 1 from app.alert_preferences p where p.visit_id = new.id and cardinality(p.triggers) = 0) then
    return null;
  end if;
  -- Serialise per location so two visits of one guest served together can't both pass the check below.
  perform pg_advisory_xact_lock(hashtextextended('review_request:' || new.location_id::text, 0));
  -- Once per guest per location in 30 days, whichever contact detail they came back with.
  if exists (select 1 from app.notifications n
             join app.visits pv on pv.id = n.visit_id
             where n.template_key = 'review_request' and n.org_id = new.org_id and pv.location_id = new.location_id
               and n.created_at > now() - interval '30 days'
               and (pv.id = new.id
                    or (new.contact_id is not null and pv.contact_id = new.contact_id)
                    or (new.guest_phone_e164 is not null and pv.guest_phone_e164 = new.guest_phone_e164)
                    or (new.guest_email is not null
                        and private.canonical_email(pv.guest_email) = private.canonical_email(new.guest_email)))) then
    return null;
  end if;
  select rc.channel, rc.ref, t.version, t.category into r
  from private.visit_recipients(new, 'review_request') rc
  cross join lateral private.resolve_template(new.org_id, new.queue_id, 'review_request', rc.channel, new.locale) t
  left join app.queues q on q.id = new.queue_id
  where private.recipient_consented(rc.channel, rc.ref, new, t.category)
    -- An email only typed at join consents to mail about the visit, not to a request after it ended:
    -- a review request needs a recorded consent (or a push subscription).
    and not (rc.channel = 'email' and rc.ref = new.id)
  order by array_position(q.channel_order, rc.channel::text) nulls last, rc.channel
  limit 1;
  if not found then
    return null;
  end if;
  insert into app.notifications (org_id, visit_id, channel, recipient_ref, template_key, template_version, category,
                                 dedupe_key, vars, next_attempt_at)
  values (new.org_id, new.id, r.channel, r.ref, 'review_request', r.version, r.category, 'review_request:' || new.id,
          jsonb_build_object('review_link', l.review_url, 'ticket', new.display_ticket),
          now() + make_interval(mins => l.review_delay_minutes))
  on conflict (dedupe_key) do nothing;
  return null;
end $$;
comment on function private.enqueue_review_request() is
  'AFTER UPDATE OF status on app.visits, to served: when the location asks for reviews, queues one review_request '
  'on the guest''s first consented channel (queue channel order) for review_delay_minutes later, unless this guest '
  '(same visit, contact, phone or email) got one at this location in the last 30 days. Skips a guest who turned '
  'every alert off and an email address only typed at join (it needs recorded consent). Reads no rating or feedback.';
revoke all on function private.enqueue_review_request() from public, anon, authenticated;
create trigger enqueue_review_request after update of status on app.visits
  for each row when (new.status = 'served' and old.status is distinct from 'served')
  execute function private.enqueue_review_request();

-- redefines api.outbox_still_relevant from 20261211142706_job_alerts.sql
create or replace function api.outbox_still_relevant(p_outbox_id uuid) returns boolean
language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((
    select (case
      -- A cancelled event's message is about the cancellation; it stands while the booking is cancelled.
      when n.appointment_id is not null and n.template_key = 'event_cancelled' then ap.status = 'cancelled'
      -- A slot offer is worth sending only while the guest's offer is still open.
      when n.appointment_id is not null and n.template_key = 'slot_offer' then
        ap.status::text = 'offered' and exists (select 1 from app.slot_waitlist w
                                                where w.appointment_id = ap.id and w.status = 'offered' and w.offer_expires_at > now())
      -- An expiry notice is about the booking that lapsed unpaid; it stands while it is still that.
      when n.appointment_id is not null and n.template_key = 'appointment_expired' then
        ap.status = 'cancelled' and ap.cancelled_reason = 'payment_expired'
      -- An appointment message goes only while the booking stands at the time it was queued for,
      -- and a reminder that quiet hours would hold back past the start is dropped, not sent late.
      when n.appointment_id is not null then
        ap.status = 'booked' and ap.starts_at > now()
        and floor(extract(epoch from ap.starts_at))::bigint = (n.vars ->> 'starts_epoch')::bigint
        and (n.channel = 'push' or n.template_key <> 'appointment_reminder'
             or private.quiet_hours_end(now(), l.tz) < ap.starts_at)
      -- Account mail is about something that already happened; it stays worth sending.
      when n.visit_id is null then true
      -- A reply to the guest's own HELP is not an alert: no preference or visit state applies.
      when n.template_key = 'help' or n.template_key like 'reply\_%' then true
      -- A review request stands while the visit is still served and the location still asks for reviews.
      when n.template_key = 'review_request' then v.status = 'served' and v.anonymized_at is null
        and private.review_url_ok(n.vars ->> 'review_link')
        and not exists (select 1 from app.alert_preferences p where p.visit_id = v.id and cardinality(p.triggers) = 0)
        and coalesce((select lo.review_request_enabled and lo.review_url is not null
                      from app.locations lo where lo.id = v.location_id), false)
      -- The guest turned this alert off after it was queued.
      when not n.template_key = any (private.visit_alert_triggers(n.visit_id)) then false
      -- The call must still stand: not undone, and not superseded by a later call or recall.
      when n.template_key = 'called' then v.status = 'called' and e.undone_by_event_id is null
        and not exists (select 1 from app.visit_events l2
                        where l2.visit_id = v.id and l2.id > n.event_id and l2.type in ('call', 'recall'))
      -- The warning is about the current call: gone once the guest is served, left or was recalled.
      when n.template_key = 'no_show_warning' then v.status = 'called'
        and not exists (select 1 from app.visit_events l2
                        where l2.visit_id = v.id and l2.id > n.event_id and l2.type in ('call', 'recall'))
      -- Removal and service are about what happened; they stand unless the staff undid them.
      when n.template_key = 'removed' then v.status = 'removed' and e.undone_by_event_id is null
      when n.template_key = 'served' then v.status = 'served' and e.undone_by_event_id is null
      -- A job's ready message stands while it is ready, unless staff undid or reopened it.
      when n.template_key = 'ready' then v.status = 'ready' and e.undone_by_event_id is null
        and not exists (select 1 from app.visit_events l2
                        where l2.visit_id = v.id and l2.id > n.event_id and l2.type = 'ready')
      when n.template_key in ('almost_up', 'position_changed', 'eta_changed') then v.status = 'waiting'
      else v.status in ('expected', 'waiting', 'called', 'serving')
    end)
    -- WhatsApp: consent, the 24 h window and an approved template are checked again at send time.
    and (n.channel <> 'whatsapp' or coalesce((
           select d.mode is not null
           from private.whatsapp_decision(n.org_id, n.recipient_ref, n.category, coalesce(v.queue_id, ap.queue_id),
                                          coalesce(v.locale, ap.locale, 'en'), n.template_key) d), false))
    from app.notifications n
    left join app.visits v on v.id = n.visit_id
    left join app.appointments ap on ap.id = n.appointment_id
    left join app.locations l on l.id = ap.location_id
    left join app.visit_events e on e.id = n.event_id
    where n.id = p_outbox_id
  ), false);
end $$;

alter type api.visit_status add attribute review_url text;

-- redefines private.visit_status from 20261211140146_status_labels.sql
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
         case when p_visit.status = 'served' and l.review_request_enabled then l.review_url end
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
  'already public on its status pages); clients resolve the label for the guest''s language and fall back to their default text; '
  'review_url: the location''s review link once the visit is served and the location asks for reviews (#276).';

notify pgrst, 'reload schema';
