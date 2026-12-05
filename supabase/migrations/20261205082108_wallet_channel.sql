-- W3 (#211): the wallet channel. A pass registration is a recipient like a push subscription: when a
-- visit's called, almost_up, position_changed, eta_changed, removed or served alert is enqueued,
-- every device holding the visit's pass gets an outbox row; the dispatcher sends an empty APNs
-- push and Wallet fetches the new pass from wallet-pass. The pass is its own opt-in (like push),
-- is held by quiet hours like a text unless the alert is urgent, and a gone registration is deleted.

-- redefines private.visit_recipients from 20261107205516_staff_number_confirm.sql
create or replace function private.visit_recipients(p_visit app.visits, p_trigger text)
returns table (channel app.notification_channel, ref uuid)
language sql stable set search_path = '' as $$
  select 'push'::app.notification_channel as channel, s.id as ref
    from app.push_subscriptions s
    where s.visit_id = p_visit.id
    union all
    -- A Wallet pass the guest added: its registration is the recipient. The pass only changes with the
    -- visit's own alerts, never with an announcement.
    select 'wallet'::app.notification_channel, r.id
    from app.pass_registrations r
    where r.visit_id = p_visit.id and p_trigger <> 'broadcast'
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
$$;

-- redefines api.claim_outbox from 20261129082837_email_details_vars.sql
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
        consent_id = case when n.channel in ('push', 'wallet') or (n.visit_id is null and n.appointment_id is null) then null else (
          select c.id from app.consents c
          where c.contact_id = n.recipient_ref and c.channel = n.channel and c.purpose = n.category
          order by c.captured_at desc limit 1) end,
        recipient_hash = case when n.channel not in ('push', 'wallet') and (n.visit_id is not null or n.appointment_id is not null) then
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
                (select jsonb_build_object('kind', 'push', 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)
                 from app.push_subscriptions s where s.id = n.recipient_ref)
              when n.channel = 'wallet' then
                (select jsonb_build_object('kind', 'wallet', 'push_token', r.push_token)
                 from app.pass_registrations r where r.id = n.recipient_ref and r.org_id = n.org_id)
              when a.value is not null then jsonb_build_object('kind', 'address', 'value', a.value)
         end,
         -- A push subscription is its own opt-in, and account mail is part of the service the
         -- member signed up for; other channels need the latest consent granted.
         n.channel in ('push', 'wallet') or (n.visit_id is null and n.appointment_id is null)
           -- Decision 20 (#398): an email typed at join consents to transactional mail about
           -- that visit only. The visit row (source, joined_at) is the record, and relevance ends
           -- it with the visit. SMS needs its own explicit consent (TCPA); marketing never rides.
           or (n.recipient_ref = coalesce(n.visit_id, n.appointment_id) and n.channel = 'email' and n.category = 'transactional')
           or coalesce((select c.status = 'granted' and c.revoked_at is null
                        from app.consents c where c.id = n.consent_id), false),
         n.channel not in ('push', 'wallet') and (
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

-- redefines api.report_outbox_result from 20261112103121_extension_hooks_3.sql
create or replace function api.report_outbox_result(p_outbox_id uuid, p_result jsonb)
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
  -- Wallet answered that the device no longer holds the pass: forget the registration.
  if v_status = 'gone' and n.channel = 'wallet' then
    delete from app.pass_registrations r where r.id = n.recipient_ref and r.org_id = n.org_id;
  end if;
  if v_status = 'gone' and n.channel not in ('push', 'wallet') then
    insert into app.suppressions (org_id, channel, value, reason)
    select n.org_id, n.channel, a.value, case v_code when 'complaint' then 'complaint' when 'unsubscribed' then 'stop' else 'bounce' end
    from (select private.notification_address(n.channel, n.visit_id, n.recipient_ref, n.org_id)) a (value)
    where a.value is not null
    on conflict (org_id, channel, value) do nothing;
  end if;
end $function$;


-- Bump the pass when an alert is queued, so the list call Wallet makes after the push already
-- shows it as changed.
create function private.touch_pass_registration() returns trigger
language plpgsql set search_path = '' as $$
begin
  update app.pass_registrations set pass_updated_at = now() where id = new.recipient_ref and org_id = new.org_id;
  return new;
end $$;
create trigger notifications_touch_pass after insert on app.notifications
  for each row when (new.channel = 'wallet') execute function private.touch_pass_registration();

-- The message text is never shown (the pass is rebuilt from the visit); a template row is what makes
-- an alert reach the channel. The locale falls back to en.
insert into app.notification_templates (org_id, trigger, channel, locale, body)
select null, t, 'wallet', 'en', '{ticket}'
from unnest(array['called', 'almost_up', 'position_changed', 'eta_changed', 'removed', 'served']) t
on conflict do nothing;
