-- Guest email links back to the live ticket (#174, audit C-1).
-- A visit's guest token is stored only as a hash and cannot be re-derived for mail (I-7), so a visit
-- email could not link to the status page. Like appointment emails (20261102231958), each visit email now
-- mints its own random link when the message is claimed for sending: this table keeps the sha256, the
-- plaintext exists only in the dispatcher's claim result and the email. The link opens the status page
-- and the guest's own actions for that one visit (it resolves through private.visit_by_token, exactly
-- like the booking token) and dies 12 hours after the visit ends.
-- Alternatives rejected: (1) re-deriving the join token from the Vault secret for mail, which breaks I-7;
-- (2) a token column on the notification row, which leaves a live credential in the outbox.
-- redefines private.visit_by_token from 20261025001800_guest_rpcs.sql
-- redefines api.claim_outbox from 20261129080900_branded_guest_email.sql

create table app.visit_link_tokens (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id),
  visit_id uuid not null,
  notification_id uuid not null,
  token_hash bytea not null unique,
  created_at timestamptz not null default now(),
  foreign key (org_id, visit_id) references app.visits (org_id, id)
);
create index visit_link_tokens_visit_idx on app.visit_link_tokens (visit_id);
alter table app.visit_link_tokens enable row level security;
revoke all on app.visit_link_tokens from anon, authenticated;
create policy visit_link_tokens_none on app.visit_link_tokens for select to authenticated using (false);
comment on table app.visit_link_tokens is
  'sha256 of the one-off status links mailed to guests. No policy and no grant: only definer functions read it.';

create function private.mint_visit_path(p_visit_id uuid, p_notification_id uuid) returns text
language plpgsql volatile set search_path = '' as $$
declare
  v_token text := rtrim(translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_'), '=');
begin
  insert into app.visit_link_tokens (org_id, visit_id, notification_id, token_hash)
  select v.org_id, v.id, p_notification_id, private.token_hash(v_token)
  from app.visits v where v.id = p_visit_id;
  return '/v/' || v_token;
end $$;
comment on function private.mint_visit_path(uuid, uuid) is
  'A new random /v/ path for a visit email; stores only its hash. Every claim of a message mints a fresh one.';
revoke all on function private.mint_visit_path(uuid, uuid) from public, anon, authenticated;

create or replace function private.visit_by_token(p_token text, p_lock boolean default false)
returns app.visits
language plpgsql volatile set search_path = '' as $$
declare
  v app.visits;
  v_ended timestamptz;
  v_hash bytea := private.token_hash(coalesce(p_token, ''));
begin
  -- Two index lookups, not one OR: this runs for anon on every guest request.
  if p_lock then
    select * into v from app.visits where guest_token_hash = v_hash for update;
    if not found then
      select b.* into v from app.visit_link_tokens t join app.visits b on b.id = t.visit_id
      where t.token_hash = v_hash for update of b;
    end if;
  else
    select * into v from app.visits where guest_token_hash = v_hash;
    if not found then
      select b.* into v from app.visit_link_tokens t join app.visits b on b.id = t.visit_id
      where t.token_hash = v_hash;
    end if;
  end if;
  if not found then
    raise exception 'not_found';
  end if;

  if v.status in ('served', 'no_show', 'cancelled', 'removed', 'expired') then
    -- Visits that ended without finished_at (rollover's expire) end at their last event.
    v_ended := coalesce(v.finished_at,
                        (select max(e.occurred_at) from app.visit_events e where e.visit_id = v.id));
    if v_ended < now() - interval '12 hours' then
      raise exception 'not_found';
    end if;
  end if;
  return v;
end $$;
comment on function private.visit_by_token(text, boolean) is
  'The visit whose guest_token_hash, or whose mailed one-off link (app.visit_link_tokens), matches p_token, locked '
  'FOR UPDATE when p_lock. Raises not_found for an unknown token and, identically, for a visit that ended (served, '
  'no_show, cancelled, removed, expired) more than 12 hours ago.';

create function ops.purge_visit_links() returns int
language sql volatile set search_path = '' as $$
  with gone as (
    delete from app.visit_link_tokens t using app.visits v
    where v.id = t.visit_id and v.status in ('served', 'no_show', 'cancelled', 'removed', 'expired')
      and coalesce(v.finished_at, (select max(e.occurred_at) from app.visit_events e where e.visit_id = v.id))
          < now() - interval '1 day'
    returning 1)
  select count(*)::int from gone
$$;
comment on function ops.purge_visit_links() is 'Deletes mailed status links of visits that ended over a day ago. Run hourly by pg_cron.';
revoke all on function ops.purge_visit_links() from public, anon, authenticated;
select cron.schedule('purge-visit-links', '41 * * * *', 'select ops.purge_visit_links()');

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
