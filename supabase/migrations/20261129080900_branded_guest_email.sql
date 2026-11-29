-- Branded guest email (#174, audit C-1 and C-2).
--   * Quiet hours hold texts only. Email and push go at once (Riz, 2026-11-29): the send window now
--     exempts them, so a booking confirmation made at 11:25 PM is mailed at once.
--   * api.claim_outbox hands the dispatcher what a branded email needs, in vars, email rows only: the
--     business name, logo path, brand colour, optional footer note, the location's name and address and the
--     guest's first name. They overwrite any stored value (as org_hide_product_branding does), so a
--     message can't claim another business's name.
--   * organizations.email_footer_note: the optional line a business adds under its emails.
-- redefines private.send_window_open from 20261108001421_send_window_owner.sql
-- redefines api.claim_outbox from 20261112132912_port_internal_2026_11_12.sql

alter table app.organizations
  add column email_footer_note text check (email_footer_note is null or length(email_footer_note) <= 300);
comment on column app.organizations.email_footer_note is
  'Optional line under every guest email (parking, phone). Plain text, at most 300 characters; escaped when rendered.';
grant update (email_footer_note) on app.organizations to authenticated, service_role;

create or replace function private.send_window_open(
  p_location_id uuid, p_template_key text, p_channel app.notification_channel, p_at timestamptz default now())
returns boolean language sql stable set search_path = '' as $$
  -- Quiet hours hold texts only: email, web push and account mail are never held, nor are the urgent
  -- keys. A text (sms, whatsapp, telegram) needs p_at inside the location's window; an unknown
  -- location has no window to wait for.
  select p_location_id is null
      or p_channel in ('push', 'email')
      or private.is_urgent_template(p_template_key)
      or coalesce(private.next_send_window(p_location_id, p_at) = p_at, true)
$$;
comment on function private.send_window_open(uuid, text, app.notification_channel, timestamptz) is
  'True when an outbox row may be sent at p_at: exempt rows (account mail, push, email, private.is_urgent_template) always, '
  'texts only inside the location''s send window in its own time zone. The only owner of this rule.';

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
        consent_id = case when n.channel = 'push' or (n.visit_id is null and n.appointment_id is null) then null else (
          select c.id from app.consents c
          where c.contact_id = n.recipient_ref and c.channel = n.channel and c.purpose = n.category
          order by c.captured_at desc limit 1) end,
        recipient_hash = case when n.channel <> 'push' and (n.visit_id is not null or n.appointment_id is not null) then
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
                'guest_first_name', nullif(split_part(btrim(coalesce(v.guest_name, ap.guest_name, '')), ' ', 1), '')))
              else '{}'::jsonb end,
         case when n.channel = 'push' then
                (select jsonb_build_object('kind', 'push', 'endpoint', s.endpoint, 'p256dh', s.p256dh, 'auth', s.auth)
                 from app.push_subscriptions s where s.id = n.recipient_ref)
              when a.value is not null then jsonb_build_object('kind', 'address', 'value', a.value)
         end,
         -- A push subscription is its own opt-in, and account mail is part of the service the
         -- member signed up for; other channels need the latest consent granted.
         n.channel = 'push' or (n.visit_id is null and n.appointment_id is null)
           -- Decision 20 (#398): an email typed at join consents to transactional mail about
           -- that visit only. The visit row (source, joined_at) is the record, and relevance ends
           -- it with the visit. SMS needs its own explicit consent (TCPA); marketing never rides.
           or (n.recipient_ref = coalesce(n.visit_id, n.appointment_id) and n.channel = 'email' and n.category = 'transactional')
           or coalesce((select c.status = 'granted' and c.revoked_at is null
                        from app.consents c where c.id = n.consent_id), false),
         n.channel <> 'push' and (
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
              then private.mint_manage_path(n.appointment_id, n.id) end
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
