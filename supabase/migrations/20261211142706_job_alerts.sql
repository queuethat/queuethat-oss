-- #274 (docs/architecture/adr/0012-job-visits.md): the "ready" alert and webhook events for jobs.
--
-- Marking a job ready queues one `ready` message (push, email, console, Telegram, SMS) through the
-- outbox like every other guest alert (I-11). It carries the ticket and the business name only: the
-- status link is never in an outbox row (I-7), so staff hand it over at drop-off. The recipient is
-- whatever contact staff entered for the drop-off. A job line offers `ready` and `removed` by default.
--
-- redefines private.alert_trigger_names from 20261030115003_notify_triggers_2a.sql
-- redefines private.template_variables from 20261211140146_status_labels.sql
-- redefines private.enqueue_for_event from 20261030115003_notify_triggers_2a.sql
-- redefines api.outbox_still_relevant from 20261103021943_booking_confirmation_mail.sql
-- redefines private.webhook_visit_event from 20261030174831_webhooks.sql

alter table app.queues drop constraint queues_notify_triggers_check;
alter table app.queues add constraint queues_notify_triggers_check
  check (notify_triggers <@ array['joined', 'called', 'almost_up', 'position_changed', 'eta_changed',
                                  'no_show_warning', 'removed', 'served', 'ready']);

-- A jobs line (new, or switched before its first visit) that kept the walk-in default offers the job alerts.
create function private.jobs_line_alerts() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.kind = 'jobs' and new.notify_triggers = '{called,almost_up,position_changed,eta_changed}' then
    new.notify_triggers := '{ready,removed}';
  end if;
  return new;
end $$;
revoke all on function private.jobs_line_alerts() from public, anon, authenticated;
create trigger jobs_line_alerts before insert or update of kind on app.queues
  for each row execute function private.jobs_line_alerts();

alter table app.alert_preferences drop constraint alert_preferences_triggers_check;
alter table app.alert_preferences add constraint alert_preferences_triggers_check
  check (triggers <@ array['called', 'almost_up', 'position_changed', 'eta_changed', 'broadcast',
                           'removed', 'served', 'joined', 'no_show_warning', 'ready']);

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
    'ready'));

create or replace function private.alert_trigger_names() returns text[]
language sql immutable set search_path = '' as $$
  select array['called', 'almost_up', 'position_changed', 'eta_changed', 'broadcast', 'removed', 'served',
               'joined', 'no_show_warning', 'ready']
$$;

create or replace function private.template_variables(p_trigger text) returns text[]
language sql immutable set search_path = '' as $$
  select case
    when p_trigger = 'broadcast' then array['ticket', 'eta_range']
    when p_trigger = 'help' then array['business_name', 'support_contact']
    when p_trigger = 'reply_join' then array['ticket', 'position', 'queue_name']
    when p_trigger = 'reply_verify' then array['code']
    when p_trigger like 'reply\_%' then array[]::text[]
    when p_trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'removed', 'served',
                       'joined', 'no_show_warning', 'ready') then
      array['guest_first_name', 'ticket', 'queue_name', 'location_name', 'counter', 'eta_range',
            'status_link', 'appointment_time', 'business_phone', 'unsubscribe_url', 'position', 'status_label']
  end
$$;

insert into app.notification_templates (trigger, channel, locale, category, subject, body)
select 'ready', c.channel, 'en', 'transactional', case when c.channel = 'email' then 'Your order is ready' end,
       'Ticket {{ticket}} is ready for pickup at {{location_name}}.' || c.suffix
from (values
  ('push'::app.notification_channel, ''),
  ('console'::app.notification_channel, ''),
  ('telegram'::app.notification_channel, ''),
  ('email'::app.notification_channel,
   E'\n\n[Not you, or no longer want these? Stop these emails: {unsubscribe_url}]')
) c (channel, suffix)
on conflict do nothing;

-- SMS defaults hold the body only; the frame adds the business name and the STOP line.
insert into app.notification_templates (trigger, channel, locale, category, subject, body) values
  ('ready', 'sms', 'en', 'transactional', null, 'Ticket {ticket} is ready for pickup.'),
  ('ready', 'sms', 'es', 'transactional', null, 'Tu ticket {ticket} esta listo para recoger.')
on conflict do nothing;

create or replace function private.enqueue_for_event() returns trigger
language plpgsql set search_path = '' as $$
declare
  v app.visits;
  w app.visits;
  threshold int;
begin
  select * into v from app.visits where id = new.visit_id;

  if new.type in ('call', 'recall') then
    perform private.enqueue_notification(v, new.id, 'called', 'e' || new.id);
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
comment on function private.enqueue_for_event() is
  'AFTER INSERT on app.visit_events: queues `called` for call and recall, `joined` for a join, `no_show_warning` for the system warning, `removed` and `served` when staff remove or complete the visit, `ready` when a job is marked ready, and `almost_up` for waiting visits now within the queue''s threshold, in the event''s transaction. Each is skipped unless the queue offers it and the guest has not switched it off. Visits that move out of range and back are not messaged twice. A join records the joiner''s baseline place and estimate; any other event then evaluates position and estimate updates (private.evaluate_renotify).';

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
comment on function api.outbox_still_relevant(uuid) is
  'False when sending would be wrong now: the guest turned the alert off, almost_up, position_changed or eta_changed once the guest is no longer waiting, called and no_show_warning after the guest moved on or was called again (called also after an undo), removed and served unless the staff undid them, a joined message for a finished visit, an appointment message whose booking changed (an appointment_expired message instead needs the booking cancelled unpaid) (an event_cancelled message instead needs the booking cancelled), or an unknown id. Account mail and replies to a guest''s own text (help, reply_*) are always still relevant. Implemented in N2 (#68), preferences in 2P-NTF1 (#173), re-notify in 2P-NTF3 (#175), the remaining triggers in 2A-NT1 (#132), events in 2B-A3 (#278), a slot_offer message while its offer is open in 2B-A1 (#276), replies in 3-SMS6 (#355).';

------------------------------------------------------------------------------------------------
-- Webhooks: a job's steps are visit events too
------------------------------------------------------------------------------------------------

alter table app.webhook_endpoints drop constraint webhook_endpoints_event_types_check;
alter table app.webhook_endpoints add constraint webhook_endpoints_event_types_check check (
  cardinality(event_types) > 0
  and event_types <@ array['visit.joined', 'visit.called', 'visit.recalled', 'visit.serving', 'visit.served',
    'visit.no_show', 'visit.cancelled', 'visit.removed', 'visit.requeued', 'visit.expired',
    'visit.reinstated', 'visit.checked_in', 'visit.in_progress', 'visit.ready', 'visit.picked_up',
    'queue.state_changed', 'queue.long', 'delivery.dead']::text[]);

create or replace function private.webhook_visit_event() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  t text := case new.type when 'joined' then 'visit.joined' when 'call' then 'visit.called'
    when 'recall' then 'visit.recalled' when 'start' then 'visit.serving' when 'complete' then 'visit.served'
    when 'no_show' then 'visit.no_show' when 'cancel' then 'visit.cancelled' when 'remove' then 'visit.removed'
    when 'requeue' then 'visit.requeued' when 'expire' then 'visit.expired' when 'reinstate' then 'visit.reinstated'
    when 'check_in' then 'visit.checked_in'
    when 'work' then 'visit.in_progress' when 'reopen' then 'visit.in_progress'
    when 'ready' then 'visit.ready' when 'pickup' then 'visit.picked_up' end;
begin
  if t is not null then
    perform private.enqueue_webhooks(new.org_id, 'v:' || new.id, t, new.occurred_at, new.visit_id,
      jsonb_build_object('visit', to_jsonb(private.v1_visit(new.visit_id))));
  end if;
  return null;
end $$;
