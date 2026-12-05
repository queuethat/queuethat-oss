-- Lane P, P2 (staff push): the fan-out. A guest joining, an appointment guest arriving and a guest
-- writing to staff each queue one generic alert per eligible staff device, through the outbox.
--
-- Alternatives (rule 7): (A) chosen: enqueue in triggers on app.visit_events and app.visit_messages,
-- the tables every entry point already writes, so a kiosk, a link, an API key or a staff entry cannot
-- forget it (rule 5). (B) rejected: call it from join_core and the guest RPCs. Each new entry point
-- would have to remember it, and join_core is redefined by many PRs.
--
-- The rows carry no visit: a staff alert says "someone joined", never who, and no relevance rule of
-- a guest's own message applies (account mail is shaped the same way). The location, its name and
-- the waiting count are snapshotted into vars. recipient_ref = app.staff_push_devices.id; the
-- channel is push (browser) or apns (iPhone).
--
-- Abuse bound (anon-reachable: a guest's join triggers this): per device, location and kind a
-- new alert is skipped while one was queued in the last 30 seconds. The check runs under an
-- advisory lock so concurrent joins cannot both pass it. So 100 joins in a minute give at most two
-- pushes per device, location and kind (a device that hears from several locations gets that bound for each); at most 50 devices per event bound the work.

alter table app.notification_templates drop constraint notification_templates_trigger_check;
alter table app.notification_templates add constraint notification_templates_trigger_check
  check (trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'broadcast', 'removed',
                     'served', 'help', 'support.break_glass', 'org.ownership_transferred',
                     'appointment_reminder', 'appointment_confirmed', 'joined', 'no_show_warning', 'event_cancelled',
                     'slot_offer', 'reply_confirmed', 'reply_left', 'reply_commands', 'reply_multiple',
                     'reply_join', 'reply_join_closed', 'usage_alert', 'broadcast_marketing', 'report_summary',
                     'credit_low', 'receipt', 'reply_verify', 'payment_failed', 'payment_grace_ending',
                     'support_request', 'support_confirmation', 'appointment_expired', 'reply_confirm_number',
                     'sms_paused', 'sms_paused_operator', 'sms_warning_operator', 'sms_digest_operator',
                     'incident_notice', 'incident_reported_operator', 'guest_incident_notice',
                     'waiver_records_expiring', 'member_verify', 'webhook_disabled', 'price_change',
                     'staff_joined', 'staff_arrived', 'staff_replied'));

-- Generic text for the lock screen: no names, no contact data. {waiting} is the count at the location.
insert into app.notification_templates (org_id, trigger, channel, locale, subject, body)
select null, v.trigger, c.channel, v.locale, '{location_name}', v.body
from (values
  ('staff_joined', 'en', 'New guest in line. {waiting} waiting.'),
  ('staff_joined', 'es', 'Nuevo cliente en la fila. {waiting} en espera.'),
  ('staff_joined', 'de', 'Neuer Gast in der Schlange. {waiting} wartend.'),
  ('staff_joined', 'fr', 'Nouveau client dans la file. {waiting} en attente.'),
  ('staff_arrived', 'en', 'A guest has arrived. {waiting} waiting.'),
  ('staff_arrived', 'es', 'Ha llegado un cliente. {waiting} en espera.'),
  ('staff_arrived', 'de', 'Ein Gast ist angekommen. {waiting} wartend.'),
  ('staff_arrived', 'fr', 'Un client est arrivé. {waiting} en attente.'),
  ('staff_replied', 'en', 'A guest sent a message.'),
  ('staff_replied', 'es', 'Un cliente ha enviado un mensaje.'),
  ('staff_replied', 'de', 'Ein Gast hat eine Nachricht gesendet.'),
  ('staff_replied', 'fr', 'Un client a envoyé un message.')
) v (trigger, locale, body)
cross join (values ('push'::app.notification_channel), ('apns')) c (channel)
on conflict do nothing;

-- The 30-second check looks a device's recent staff alerts up by recipient.
create index notifications_staff_alert_idx on app.notifications (recipient_ref, created_at desc)
  where template_key like 'staff\_%';

create function private.enqueue_staff_alert(
  p_kind text, p_org_id uuid, p_location_id uuid, p_queue_id uuid, p_assigned_user_id uuid, p_event_id bigint
) returns int
language plpgsql volatile set search_path = '' as $$
declare
  d record;
  v_key text := 'staff_' || p_kind;
  v_waiting int;
  v_loc app.locations;
  v_use_shifts boolean;
  v_shift_roster boolean;
  v_vars jsonb;
  n int := 0;
  v_rows int;
begin
  -- Most orgs have no registered device: a join then costs one index probe.
  if not exists (select 1 from app.staff_push_devices x where x.org_id = p_org_id and x.disabled_at is null) then
    return 0;
  end if;
  select * into v_loc from app.locations l where l.id = p_location_id and l.org_id = p_org_id;
  if not found or not exists (select 1 from app.organizations o where o.id = p_org_id and o.status = 'active') then
    return 0;
  end if;
  select coalesce(q.use_shift_schedule, false) into v_use_shifts from app.queues q where q.id = p_queue_id;
  v_shift_roster := coalesce(v_use_shifts, false) and private.scheduled_servers(p_location_id) > 0;

  -- Locked in id order, so two joins at one location never take the same devices in opposite orders.
  for d in
    select * from (
    select dev.id, dev.platform, dev.last_seen
    from app.staff_push_devices dev
    join app.memberships m on m.org_id = dev.org_id and m.user_id = dev.user_id
    left join app.staff_alert_prefs p on p.org_id = dev.org_id and p.user_id = dev.user_id
    where dev.org_id = p_org_id and dev.disabled_at is null
      and (dev.location_id is null or dev.location_id = p_location_id)
      and (m.location_ids is null or p_location_id = any (m.location_ids))
      and p_kind = any (coalesce(p.types, array['joined', 'arrived', 'replied']))
      and (coalesce(p.scope, 'assigned_or_unassigned') = 'all'
           or p_assigned_user_id is null or p_assigned_user_id = dev.user_id)
      -- On break or away (reported in the last 12 hours, as the ETA counts them).
      and not exists (select 1 from app.staff_presence sp
                      where sp.user_id = dev.user_id and sp.location_id = p_location_id
                        and sp.status in ('break', 'away') and sp.updated_at > now() - interval '12 hours')
      -- Off shift: the queue runs on the shift roster and this member is not on it now.
      and not (v_shift_roster and not exists (select 1 from app.staff_shifts s
                                              where s.user_id = dev.user_id and s.location_id = p_location_id
                                                and s.during @> now()))
      -- A shared counter tablet's own account: alerts follow people, who sign in with a PIN.
      and not exists (select 1 from app.operator_sessions os
                      where os.org_id = dev.org_id and os.device_user_id = dev.user_id and os.ended_at is null and os.expires_at > now())
      -- A member limited to some lines is alerted for those lines only.
      and not exists (select 1 from app.organizations o
                      where o.id = dev.org_id and o.scope_staff_to_lines and m.queue_ids is not null
                        and p_queue_id is not null and not (p_queue_id = any (m.queue_ids))
                        and not exists (select 1 from app.queues pq
                                        where pq.pulls_from = p_queue_id and pq.id = any (m.queue_ids)))
    order by dev.last_seen desc, dev.id
    limit 50
    ) s order by s.id
  loop
    -- Never wait: a busy lock means another join is queuing this device's alert right now.
    continue when not pg_try_advisory_xact_lock(hashtextextended('staff_alert:' || d.id || ':' || p_location_id || ':' || p_kind, 0));
    continue when exists (
      select 1 from app.notifications x
      where x.recipient_ref = d.id and x.template_key = v_key and x.template_key like 'staff\_%'
        and x.created_at > now() - interval '30 seconds'
        and x.vars ->> 'location_id' = p_location_id::text);
    if v_vars is null then
      -- Counted through the location's queues, whose index covers waiting visits.
      select count(*)::int into v_waiting from app.visits x
      where x.queue_id in (select q.id from app.queues q where q.location_id = p_location_id) and x.status = 'waiting';
      v_vars := jsonb_build_object('location_id', p_location_id, 'location_name', v_loc.name,
                                   'waiting', v_waiting, 'badge', v_waiting);
    end if;
    insert into app.notifications (org_id, visit_id, event_id, channel, recipient_ref, template_key, template_version,
                                   vars, dedupe_key)
    values (p_org_id, null, p_event_id, case d.platform when 'ios' then 'apns' else 'push' end::app.notification_channel,
            d.id, v_key, 1, v_vars, 'staff:' || p_kind || ':' || d.id || ':' || coalesce(p_event_id, 0) || ':' || extract(epoch from clock_timestamp()))
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    n := n + v_rows;
  end loop;
  return n;
end $$;
comment on function private.enqueue_staff_alert(text, uuid, uuid, uuid, uuid, bigint) is
  'Queues one generic alert (staff_joined, staff_arrived or staff_replied) for every eligible staff '
  'device of the location, and returns how many. Eligible: device active and not limited to another '
  'location; member works at the location, wants the kind, and the guest is unassigned or assigned to '
  'them (or they chose all); not on break or away; on the shift roster when the queue uses one; not a '
  'shared tablet account in an operator session; within their lines when the org scopes staff to '
  'lines. At most one per device, location and kind in 30 seconds, whatever the rate of guests; at '
  'most 50 devices per call. The row has no visit and no names: location, location name and waiting '
  'count only.';
revoke all on function private.enqueue_staff_alert(text, uuid, uuid, uuid, uuid, bigint) from public, anon, authenticated;

create function private.staff_alert_on_event() returns trigger
language plpgsql set search_path = '' as $$
declare
  v app.visits;
  k text;
begin
  -- Staff who add or check in a guest themselves already know; a kiosk, a link, an API key or
  -- the system acting for the guest is news.
  if new.actor_kind = 'staff' then return null; end if;
  k := case when new.type = 'joined' and new.to_status = 'waiting' then 'joined'
            when new.type = 'check_in' then 'arrived' end;
  if k is null then return null; end if;
  select * into v from app.visits where id = new.visit_id;
  begin
    perform private.enqueue_staff_alert(k, v.org_id, v.location_id, v.queue_id, v.assigned_staff_id, new.id);
  exception when others then
    -- A guest's join must never fail because a staff alert could not be queued.
    raise warning 'staff alert skipped: %', sqlstate;
  end;
  return null;
end $$;
comment on function private.staff_alert_on_event() is
  'AFTER INSERT on app.visit_events: a guest joining the line (not an expected booking) or arriving '
  'for a booking, by anyone but staff, queues the staff alert. Never raises on a missing device.';
revoke all on function private.staff_alert_on_event() from public, anon, authenticated;
create trigger staff_alert_on_event after insert on app.visit_events
  for each row when (new.type in ('joined', 'check_in')) execute function private.staff_alert_on_event();

create function private.staff_alert_on_message() returns trigger
language plpgsql set search_path = '' as $$
declare
  v app.visits;
begin
  select * into v from app.visits where id = new.visit_id;
  begin
    perform private.enqueue_staff_alert('replied', v.org_id, v.location_id, v.queue_id, v.assigned_staff_id, null);
  exception when others then
    raise warning 'staff alert skipped: %', sqlstate;
  end;
  return null;
end $$;
comment on function private.staff_alert_on_message() is
  'AFTER INSERT on app.visit_messages from a guest: queues the staff_replied alert.';
revoke all on function private.staff_alert_on_message() from public, anon, authenticated;
create trigger staff_alert_on_message after insert on app.visit_messages
  for each row when (new.sender = 'guest') execute function private.staff_alert_on_message();

-- Staff alerts need a recipient the dispatcher can address: claim_outbox returns a staff member's
-- browser (push) or iPhone (apns) for them, and treats both as their own opt-in like a guest's
-- push subscription (no consent or suppression lookup).
-- redefines api.claim_outbox from 20261205082108_wallet_channel.sql
create or replace function api.claim_outbox(p_limit int, p_lease_seconds int) returns setof api.outbox_job
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_limit is null or p_limit not between 1 and 200
     or p_lease_seconds is null or p_lease_seconds not between 1 and 600 then
    raise exception 'invalid_input';
  end if;

  -- Send window (3-CG9, C5): a row that is outside its window waits for the next opening instead of
  -- being claimed, so a deferral costs no attempt and no dispatcher call. private.send_window_open owns
  -- which rows are exempt.
  update app.notifications n
  set next_attempt_at = w.opens, quiet_hours_deferred = true
  from (select x.id, private.next_send_window(coalesce(v.location_id, ap.location_id), now()) as opens
        from app.notifications x
        left join app.visits v on v.id = x.visit_id
        left join app.appointments ap on ap.id = x.appointment_id
        where x.status in ('queued', 'failed') and x.next_attempt_at <= now()
          and not private.send_window_open(coalesce(v.location_id, ap.location_id), x.template_key, x.channel, now())
        for update of x skip locked) w
  where n.id = w.id and w.opens > now();

  update app.notifications
  set status = 'dead', error_code = 'lease_expired', locked_until = null
  where status = 'claimed' and locked_until < now() and attempts + 1 >= private.outbox_max_attempts();

  return query
  with due as (
    select n.id
    from app.notifications n
    left join app.visits dv on dv.id = n.visit_id
    left join app.appointments dap on dap.id = n.appointment_id
    where ((n.status in ('queued', 'failed') and n.next_attempt_at <= now())
        or (n.status = 'claimed' and n.locked_until < now()))
      -- The window is checked again here: nothing outside it is ever claimed, whatever was queued
      -- after the deferral pass above.
      and private.send_window_open(coalesce(dv.location_id, dap.location_id), n.template_key, n.channel, now())
    order by n.next_attempt_at
    limit p_limit
    for update of n skip locked
  ),
  claimed as (
    update app.notifications n
    set status = 'claimed',
        locked_until = now() + make_interval(secs => p_lease_seconds),
        attempts = n.attempts + case when n.status = 'claimed' then 1 else 0 end,
        consent_id = case when n.channel in ('push', 'wallet', 'apns') or (n.visit_id is null and n.appointment_id is null) then null else (
          select c.id from app.consents c
          where c.contact_id = n.recipient_ref and c.channel = n.channel and c.purpose = n.category
          order by c.captured_at desc limit 1) end,
        recipient_hash = case when n.channel not in ('push', 'wallet', 'apns') and (n.visit_id is not null or n.appointment_id is not null) then
          encode(sha256(convert_to(private.canonical_email(
            private.notification_address(n.channel, n.visit_id, n.recipient_ref, n.org_id)), 'UTF8')), 'hex')
        end
    from due
    where n.id = due.id
    returning n.*
  )
  select n.id, n.org_id, n.visit_id, n.channel, n.category, n.template_key, n.template_version,
         coalesce(v.locale, ap.locale, o.default_locale), t.subject, case when n.channel = 'sms' and n.template_key <> 'help'
              and (n.visit_id is not null or private.is_member_phone(n.recipient_ref, n.org_id))
              then private.sms_compose(t.body, t.locale) else t.body end,
         (case when n.category = 'marketing' then
              base.vars || jsonb_build_object('org_legal_name', o.legal_name, 'org_postal_address', o.postal_address)
              else base.vars end) || jsonb_build_object('org_hide_product_branding', o.hide_product_branding)
           || case when n.channel = 'email' and (n.visit_id is not null or n.appointment_id is not null) then jsonb_strip_nulls(jsonb_build_object(
                'brand_name', o.name, 'brand_logo_path', o.logo_path, 'brand_color', o.brand_primary,
                'brand_footer_note', o.email_footer_note, 'brand_location', l.name, 'brand_address', l.address,
                'guest_first_name', nullif(split_part(btrim(coalesce(v.guest_name, ap.guest_name, '')), ' ', 1), ''),
                'brand_service', (select sv.name from app.services sv where sv.id = coalesce(v.service_id, ap.service_id)),
                'brand_ahead', case when v.status = 'waiting' then greatest(private.visit_position(v) - 1, 0) end,
                'brand_eta', (select to_jsonb(e) from private.visit_eta(v.id) e),
                'brand_when', ap.starts_at,
                'brand_minutes', (extract(epoch from ap.ends_at - ap.starts_at) / 60)::int))
              else '{}'::jsonb end,
         case when n.channel = 'push' then
                -- A guest's subscription, else a staff member's browser (a staff alert has no visit).
                coalesce(
                  (select jsonb_build_object('kind', 'push', 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)
                   from app.push_subscriptions s where s.id = n.recipient_ref),
                  (select jsonb_build_object('kind', 'push', 'endpoint', d.endpoint, 'p256dh', d.p256dh, 'auth', d.auth)
                   from app.staff_push_devices d
                   where d.id = n.recipient_ref and d.org_id = n.org_id and d.platform = 'web' and d.disabled_at is null))
              when n.channel = 'apns' then
                (select jsonb_build_object('kind', 'apns', 'token', d.token)
                 from app.staff_push_devices d
                 where d.id = n.recipient_ref and d.org_id = n.org_id and d.platform = 'ios' and d.disabled_at is null)
              when n.channel = 'wallet' then
                (select jsonb_build_object('kind', 'wallet', 'push_token', r.push_token)
                 from app.pass_registrations r where r.id = n.recipient_ref and r.org_id = n.org_id)
              when a.value is not null then jsonb_build_object('kind', 'address', 'value', a.value)
         end,
         -- A push subscription is its own opt-in, and account mail is part of the service the
         -- member signed up for; other channels need the latest consent granted.
         n.channel in ('push', 'wallet', 'apns') or (n.visit_id is null and n.appointment_id is null)
           -- Decision 20 (#398): an email typed at join consents to transactional mail about
           -- that visit only. The visit row (source, joined_at) is the record, and relevance ends
           -- it with the visit. SMS needs its own explicit consent (TCPA); marketing never rides.
           or (n.recipient_ref = coalesce(n.visit_id, n.appointment_id) and n.channel = 'email' and n.category = 'transactional')
           or coalesce((select c.status = 'granted' and c.revoked_at is null
                        from app.consents c where c.id = n.consent_id), false),
         n.channel not in ('push', 'wallet', 'apns') and (
           -- The org's own list, plus bounces and complaints from any org: the address is dead
           -- or unwilling everywhere.
           exists (select 1 from app.suppressions sp
                   where sp.channel = n.channel and private.canonical_email(sp.value) = private.canonical_email(a.value)
                     and (sp.org_id = n.org_id or sp.reason in ('bounce', 'complaint')))
           -- Guest messages per address across the platform, so joins at many venues with one
           -- typed address can't flood it. Rows other batches hold count too; rows in this
           -- batch don't, so one batch can overshoot.
           or (n.recipient_hash is not null and (
                 select count(*) from app.notifications s
                 where s.recipient_hash = n.recipient_hash and s.status in ('claimed', 'sent')
                   and s.updated_at > now() - interval '1 day') >= private.address_daily_cap())),
         l.tz, n.attempts,
         -- A visit's token is stored hashed, so no message can link to its status page. An appointment
         -- email gets a one-off manage link instead: minted here, stored only as a hash, shown nowhere
         -- but this return value. A retry mints another and keeps the first (it may already be in a delivered mail).
         case when n.channel = 'email' and n.appointment_id is not null and n.template_key like 'appointment\_%'
              then private.mint_manage_path(n.appointment_id, n.id)
              when n.channel = 'email' and n.visit_id is not null and n.category = 'transactional'
              then private.mint_visit_path(n.visit_id, n.id) end
  from claimed n
  join app.organizations o on o.id = n.org_id
  cross join lateral (select private.notification_address(n.channel, n.visit_id, n.recipient_ref, n.org_id)) a (value)
  -- Account mail has no visit or appointment, so no location time zone either.
  left join app.visits v on v.id = n.visit_id
  left join app.appointments ap on ap.id = n.appointment_id
  left join app.locations l on l.id = coalesce(v.location_id, ap.location_id)
  -- The business's name is not stored on the row, so the join confirmation said "us". Fill it here
  -- from the location; a value the row already carries (appointments set their own) wins.
  -- SMS text is made safe here, for every SMS row, whatever enqueued it (issue #1247).
  cross join lateral (select case when n.channel = 'sms'
                        then private.sms_safe_vars(jsonb_strip_nulls(jsonb_build_object('location_name', l.name)) || n.vars,
                                                   coalesce(v.locale, ap.locale, o.default_locale), o.name)
                        else jsonb_strip_nulls(jsonb_build_object('location_name', l.name)) || n.vars end) base (vars)
  left join lateral private.resolve_template(n.org_id, coalesce(v.queue_id, ap.queue_id), n.template_key, n.channel,
                                             coalesce(v.locale, ap.locale, o.default_locale)) t on true;
end $$;
notify pgrst, 'reload schema';
