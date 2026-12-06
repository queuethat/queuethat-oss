-- Extension hooks 4: outbound channels a deployment adds to the outbox (for example an app's push).
-- Each hook does nothing here, so the open-source outbox stays browser push, email, SMS, WhatsApp and
-- Telegram. A deployment that replaces a hook's body adds a channel without redefining the outbox
-- functions (the same pattern as 20261112085032_extension_hooks.sql).
--
-- Alternatives (rule 7): (A) chosen: five no-op hooks at the points the outbox already branches on
-- the channel. (B) rejected: the deployment redefines claim_outbox, visit_recipients and friends,
-- which drops a public fix every time the public copy changes (check-redefinitions guards that).

create function private.ext_visit_recipients(p_visit app.visits, p_trigger text)
returns table (channel app.notification_channel, ref uuid)
language sql stable set search_path = '' as $$ select null::app.notification_channel, null::uuid where false $$;
revoke execute on function private.ext_visit_recipients(app.visits, text) from public;
comment on function private.ext_visit_recipients(app.visits, text) is
  'Extension hook: extra (channel, recipient_ref) rows for a visit''s alert, beyond push, email, SMS, WhatsApp and Telegram. Nothing here.';

create function private.ext_recipient(p_channel app.notification_channel, p_ref uuid, p_org_id uuid) returns jsonb
language sql stable set search_path = '' as $$ select null::jsonb $$;
revoke execute on function private.ext_recipient(app.notification_channel, uuid, uuid) from public;
comment on function private.ext_recipient(app.notification_channel, uuid, uuid) is
  'Extension hook: the recipient object api.claim_outbox hands the dispatcher for a channel the deployment added (null drops the row as unaddressable). Nothing here.';

create function private.ext_own_opt_in(p_channel app.notification_channel) returns boolean
language sql immutable set search_path = '' as $$ select false $$;
revoke execute on function private.ext_own_opt_in(app.notification_channel) from public;
comment on function private.ext_own_opt_in(app.notification_channel) is
  'Extension hook: true for a deployment-added channel whose registration is its own opt-in (like browser push): no consent row, no contact address, no suppression. False here.';

create function private.ext_staff_device_valid(p_platform text, p_token text, p_endpoint text, p_p256dh text, p_auth text) returns boolean
language sql immutable set search_path = '' as $$ select false $$;
revoke execute on function private.ext_staff_device_valid(text, text, text, text, text) from public;
comment on function private.ext_staff_device_valid(text, text, text, text, text) is
  'Extension hook: true when a staff device of a platform the deployment added is well formed. False here, so only web is accepted.';

create function private.ext_staff_channel(p_platform text) returns app.notification_channel
language sql immutable set search_path = '' as $$ select null::app.notification_channel $$;
revoke execute on function private.ext_staff_channel(text) from public;
comment on function private.ext_staff_channel(text) is
  'Extension hook: the outbox channel for a staff alert to a device of an added platform (null falls back to push). Nothing here.';

-- redefines private.visit_recipients from 20261206082839_remove_device_apps.sql
CREATE OR REPLACE FUNCTION private.visit_recipients(p_visit app.visits, p_trigger text)
 RETURNS TABLE(channel app.notification_channel, ref uuid)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select 'push'::app.notification_channel as channel, s.id as ref
    from app.push_subscriptions s
    where s.visit_id = p_visit.id
    union all
    -- Channels a deployment adds (private.ext_visit_recipients; none here).
    select h.channel, h.ref from private.ext_visit_recipients(p_visit, p_trigger) h
    union all
    -- A guest who joined on WhatsApp is answered there.
    select case when gc.channel = 'email' then 'email'
                when p_visit.source = 'whatsapp' then 'whatsapp' else 'sms' end::app.notification_channel, gc.id
    from app.guest_contacts gc
    where gc.id = p_visit.contact_id and gc.org_id = p_visit.org_id
      -- A number typed at the join form and ticked for texts is only the guest's word for it
      -- (api.guest_grant_consent does not prove the phone). Texts reach it once the guest has
      -- entered the code sent to it (verified_at). Staff and import contacts, and a guest who
      -- joined on WhatsApp (they messaged first), are not typed-in numbers.
      and not (gc.channel = 'phone' and gc.created_source in ('online', 'kiosk')
               and p_visit.source <> 'whatsapp' and gc.verified_at is null)
      -- Over the shared number a staff-typed number is only staff's word for it (the attestation is not the
      -- owner's consent): it is texted once the guest has replied YES to the confirmation (verified_at).
      and not (gc.channel = 'phone' and gc.created_source = 'staff' and p_visit.source <> 'whatsapp'
               and gc.verified_at is null and private.platform_sms_mode(p_visit.org_id))
      -- "Message everyone" is not sent by SMS over the shared number unless the deployment allows it.
      and not (gc.channel = 'phone' and p_visit.source <> 'whatsapp' and p_trigger = 'broadcast'
               and not private.sms_broadcast_allowed(p_visit.org_id))
    union all
    -- A Telegram chat the guest linked from the status page (#252): its contact is the recipient.
    select 'telegram'::app.notification_channel, l.contact_id
    from app.channel_link_codes l
    where l.visit_id = p_visit.id and l.channel = 'telegram' and l.used_at is not null
      and l.contact_id is not null
    union all
    -- Online and kiosk joins keep what the guest typed on the visit (join_hardening); the visit
    -- itself is the recipient, so recipient_ref is the visit id. The address is unverified, so
    -- only the org's earliest live visit with it is mailed: repeated joins with someone else's
    -- address (or +tag and dot variants of it, canonical_email) send one visit's messages, not one
    -- per join.
    select ch.channel, p_visit.id
    from (values ('email'::app.notification_channel, p_visit.guest_email),
                 ('sms'::app.notification_channel, p_visit.guest_phone_e164)) ch (channel, value)
    where p_visit.contact_id is null and ch.value is not null
      -- Free text from staff never goes to an address a guest only typed (nobody verified it).
      and p_trigger <> 'broadcast'
      -- A number typed at the online or kiosk join form is texted only through its verified contact
      -- (first branch). Before that the visit has no contact row, so without this line the number
      -- would be texted the moment a consent tick lands (almost_up fires at join, #1127 follow-up).
      and not (ch.channel = 'sms' and p_visit.source in ('online', 'kiosk'))
      -- Nor does the automatic join message to a typed email (a typed phone still gets it: a
      -- text-to-join guest texted from that number).
      and not (p_trigger = 'joined' and ch.channel = 'email')
      and not exists (
        select 1 from app.visits o
        where o.org_id = p_visit.org_id and o.id <> p_visit.id
          and o.status in ('waiting', 'called', 'serving')
          and case ch.channel when 'email' then private.canonical_email(o.guest_email)
                              else o.guest_phone_e164 end
              = case ch.channel when 'email' then private.canonical_email(ch.value) else ch.value end
          and (o.joined_at, o.id) < (p_visit.joined_at, p_visit.id))
$function$;

-- redefines api.claim_outbox from 20261206082839_remove_device_apps.sql
CREATE OR REPLACE FUNCTION api.claim_outbox(p_limit integer, p_lease_seconds integer)
 RETURNS SETOF api.outbox_job
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        consent_id = case when n.channel = 'push' or private.ext_own_opt_in(n.channel) or (n.visit_id is null and n.appointment_id is null) then null else (
          select c.id from app.consents c
          where c.contact_id = n.recipient_ref and c.channel = n.channel and c.purpose = n.category
          order by c.captured_at desc limit 1) end,
        recipient_hash = case when n.channel <> 'push' and not private.ext_own_opt_in(n.channel) and (n.visit_id is not null or n.appointment_id is not null) then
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
              when private.ext_own_opt_in(n.channel) then private.ext_recipient(n.channel, n.recipient_ref, n.org_id)
              when a.value is not null then jsonb_build_object('kind', 'address', 'value', a.value)
         end,
         -- A push subscription is its own opt-in, and account mail is part of the service the
         -- member signed up for; other channels need the latest consent granted.
         n.channel = 'push' or private.ext_own_opt_in(n.channel) or (n.visit_id is null and n.appointment_id is null)
           -- Decision 20 (#398): an email typed at join consents to transactional mail about
           -- that visit only. The visit row (source, joined_at) is the record, and relevance ends
           -- it with the visit. SMS needs its own explicit consent (TCPA); marketing never rides.
           or (n.recipient_ref = coalesce(n.visit_id, n.appointment_id) and n.channel = 'email' and n.category = 'transactional')
           or coalesce((select c.status = 'granted' and c.revoked_at is null
                        from app.consents c where c.id = n.consent_id), false),
         n.channel <> 'push' and not private.ext_own_opt_in(n.channel) and (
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
end $function$;

-- redefines api.report_outbox_result from 20261206082839_remove_device_apps.sql
CREATE OR REPLACE FUNCTION api.report_outbox_result(p_outbox_id uuid, p_result jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  n app.notifications;
  v_status text := p_result ->> 'status';
  v_code text := left(p_result ->> 'error_code', 100);
  v_provider text;
  v_segments int := (p_result ->> 'segments')::int;
  v_cost bigint := (p_result ->> 'cost_micros')::bigint;
  v_source text;
  v_currency char(3);
  v_rate app.provider_rates;
begin
  if v_status is null or v_status not in ('sent', 'failed', 'suppressed', 'gone') then
    raise exception 'invalid_input';
  end if;
  select * into n from app.notifications where id = p_outbox_id for update;
  if not found then
    raise exception 'not_found';
  end if;
  -- A report for a row this dispatcher no longer holds (its lease expired) changes nothing.
  if n.status <> 'claimed' then
    return;
  end if;

  v_provider := coalesce(left(p_result ->> 'provider', 50), n.provider);
  if v_status = 'sent' then
    if v_cost is not null then
      v_source := 'provider';
      v_currency := coalesce(left(p_result ->> 'currency', 3), 'USD');
    elsif n.channel in ('sms', 'whatsapp') then
      -- The provider quoted no price: estimate from the rate table and reconcile later (3-SMS2).
      v_rate := private.message_rate(n.org_id, v_provider, n.channel,
        (select c.country_code from app.guest_contacts c where c.id = n.recipient_ref and c.org_id = n.org_id));
      if v_rate.id is not null then
        v_segments := coalesce(v_segments, 1);
        v_cost := v_segments * v_rate.micros_per_unit;
        v_currency := v_rate.currency;
        v_source := 'estimate';
      end if;
    end if;
  end if;

  update app.notifications set
    status = case
      when v_status = 'sent' then 'sent'
      when v_status = 'suppressed' and v_code = 'quiet_hours' then 'queued'
      when v_status = 'suppressed' then 'suppressed'
      when v_status = 'failed' and coalesce((p_result ->> 'retryable')::boolean, false)
           and n.attempts + 1 < private.outbox_max_attempts() then 'failed'
      else 'dead'
    end::app.notification_status,
    attempts = n.attempts + case when v_status in ('failed', 'gone') then 1 else 0 end,
    -- 30 s, 1, 2, 4, 8 min; quiet hours look again every 15 min until the window opens.
    next_attempt_at = case
      when v_status = 'failed' then now() + interval '30 seconds' * power(2, n.attempts)
      when v_code = 'quiet_hours' then now() + interval '15 minutes'
      else n.next_attempt_at
    end,
    quiet_hours_deferred = n.quiet_hours_deferred or v_code is not distinct from 'quiet_hours',
    locked_until = null,
    provider = v_provider,
    provider_message_id = left(p_result ->> 'provider_message_id', 200),
    error_code = case when v_status = 'gone' then coalesce(v_code, 'gone') else v_code end,
    segments = v_segments,
    cost_micros = v_cost,
    currency = coalesce(v_currency, n.currency),
    cost_source = v_source,
    sent_at = case when v_status = 'sent' then now() else n.sent_at end
  where id = n.id;

  -- What the deployment does with a finished send (private.ext_send_reported), such as charging for it.
  perform private.ext_send_reported(n.id, n.org_id, n.channel::text, v_status, v_cost, v_segments);

  -- A push service that answers 404/410 has dropped the subscription for good.
  if v_status = 'gone' and n.channel = 'push' then
    delete from app.push_subscriptions s where s.id = n.recipient_ref and s.org_id = n.org_id;
  end if;
  -- An email or SMS that is gone bounced hard, or the recipient complained (error_code
  -- complaint); claim_outbox honours both in every org. error_code unsubscribed (the guest opted out
  -- of this org's sender, e.g. Twilio 21610) is a per-org stop: it must not block other orgs.
  if v_status = 'gone' and n.channel <> 'push' and not private.ext_own_opt_in(n.channel) then
    insert into app.suppressions (org_id, channel, value, reason)
    select n.org_id, n.channel, a.value, case v_code when 'complaint' then 'complaint' when 'unsubscribed' then 'stop' else 'bounce' end
    from (select private.notification_address(n.channel, n.visit_id, n.recipient_ref, n.org_id)) a (value)
    where a.value is not null
    on conflict (org_id, channel, value) do nothing;
  end if;
end $function$;

-- redefines api.register_staff_device from 20261206082839_remove_device_apps.sql
CREATE OR REPLACE FUNCTION api.register_staff_device(p_org_id uuid, p_platform text, p_token text DEFAULT NULL::text, p_endpoint text DEFAULT NULL::text, p_p256dh text DEFAULT NULL::text, p_auth text DEFAULT NULL::text, p_location_id uuid DEFAULT NULL::uuid, p_app_version text DEFAULT NULL::text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  uid uuid := (select auth.uid());
  v_p256dh text := rtrim(p_p256dh, '=');
  v_auth text := rtrim(p_auth, '=');
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  -- A shared counter tablet signs in as one account and members take turns on it with a PIN.
  -- Alerts follow a person, so an operator token cannot register a device.
  if (private.operator_session()).id is not null then raise exception 'permission_denied' using errcode = '42501'; end if;
  if not private.has_role(p_org_id, null, 'staff')
     or not exists (select 1 from app.memberships m where m.org_id = p_org_id and m.user_id = uid) then
    raise exception 'not_found';
  end if;
  if p_location_id is not null and not exists (
       select 1 from app.locations l where l.id = p_location_id and l.org_id = p_org_id) then
    raise exception 'not_found';
  end if;
  if p_platform = 'web' then
    if not private.is_push_endpoint(p_endpoint) or v_p256dh !~ '^[A-Za-z0-9_-]{87}$'
       or v_auth !~ '^[A-Za-z0-9_-]{22}$' or p_token is not null then
      raise exception 'invalid_input';
    end if;
  elsif private.ext_staff_device_valid(p_platform, p_token, p_endpoint, p_p256dh, p_auth) then
    null; -- a platform the deployment adds
  else
    raise exception 'invalid_input';
  end if;

  -- The same device registering again, as the same or another member, is one row: it moves.
  insert into app.staff_push_devices as d
    (org_id, user_id, location_id, platform, token, endpoint, p256dh, auth, app_version)
  values (p_org_id, uid, p_location_id, p_platform, p_token, p_endpoint, v_p256dh, v_auth, p_app_version)
  on conflict (platform, device_key) do update
    set org_id = excluded.org_id, user_id = excluded.user_id, location_id = excluded.location_id,
        p256dh = excluded.p256dh, auth = excluded.auth, app_version = excluded.app_version,
        last_seen = now(), disabled_at = null;

  -- One member has a handful of devices at most; keep the five most recent so this cannot grow.
  delete from app.staff_push_devices d
  where d.org_id = p_org_id and d.user_id = uid and d.id not in (
    select k.id from app.staff_push_devices k where k.org_id = p_org_id and k.user_id = uid
    order by k.last_seen desc, k.id desc limit 5);
end $function$;

-- redefines private.enqueue_staff_alert from 20261206082839_remove_device_apps.sql
CREATE OR REPLACE FUNCTION private.enqueue_staff_alert(p_kind text, p_org_id uuid, p_location_id uuid, p_queue_id uuid, p_assigned_user_id uuid, p_event_id bigint)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
    values (p_org_id, null, p_event_id, case d.platform when 'web' then 'push' else coalesce(private.ext_staff_channel(d.platform), 'push') end::app.notification_channel,
            d.id, v_key, 1, v_vars, 'staff:' || p_kind || ':' || d.id || ':' || coalesce(p_event_id, 0) || ':' || extract(epoch from clock_timestamp()))
    on conflict (dedupe_key) do nothing;
    get diagnostics v_rows = row_count;
    n := n + v_rows;
  end loop;
  return n;
end $function$;

