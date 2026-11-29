-- Audit B-3 (#173): a booked guest inside the change window is told to "contact the business" with no way to.
-- api.appointment_status gains `contact`: the business's own support contact (organizations.support_contact,
-- the text the business typed for its guests), null when none is set. It is business data the guest already
-- sees in the HELP text message; never the guest's own contact data (I-13).
--
-- Check-in from the appointment page (#173, AC1). The links in appointment emails carry a one-off manage token, not the
-- booking token (the server stores only the booking token's hash, I-7), so a guest arriving from an email could not
-- reach the visit behind the appointment. private.visit_by_token now also accepts a manage token of an appointment that
-- has not ended, resolving it to that appointment's visit; every guest visit function goes through it, so the status
-- page and check-in work from either link. This widens 20261102231958_appointment_manage_links.sql, which kept the visit
-- status page behind the booking token ("nothing else"): a manage token already lets its holder cancel or move the
-- booking, and the status page shows no contact data (I-13), so the extra reach is the guest's own place in line and
-- everything the status link does: the status and on-the-day actions (check in, on my way, a bit more time, undo), alert preferences and push, companions, staff chat, the Telegram link and text consent. It still dies when the appointment ends.
-- Alternatives (rule 7): a new anon "check in by manage token" RPC (rejected: a second guest entry point repeating
-- guest_act's rules) vs redirecting the page to /v/<booking token> (impossible: the token is not stored) vs one more
-- way into visit_by_token (chosen). Same signature and error: an unknown or expired token is still not_found.
--
-- Alternatives (rule 7) for the contact line: a second anon read for the location's contact (rejected: another guest entry point
-- and token lookup for one text field) vs a trailing attribute on api.appointment_status (chosen, as
-- provider_name was). The type is not a phase-0 contract and PostgREST returns it keyed by name.

alter type api.appointment_status add attribute contact text;

-- redefines private.appointment_status_of from 20261112132912_port_internal_2026_11_12.sql
create or replace function private.appointment_status_of(p_a app.appointments) returns api.appointment_status
language sql stable set search_path = '' as $$
  select row(p_a.starts_at, p_a.ends_at, p_a.status::text, s.name, l.name, l.slug,
             p_a.event_id is null and p_a.status = 'booked'
               and p_a.starts_at - now() >= make_interval(mins => coalesce(bp.min_notice_minutes, 0)),
             p_a.status::text in ('booked', 'pending_payment') and p_a.starts_at > now(),
             now(),
             case when q.kind = 'provider' then q.name end,
             nullif(btrim(o.support_contact), ''))::api.appointment_status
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
  'it can still be moved or cancelled, and the server time. Never includes the guest''s contact data or staff '
  'accounts. Unknown tokens and tokens past their life (12 h after the appointment ended or was cancelled) '
  'raise the same not_found.';

-- redefines private.visit_by_token from 20261129081830_visit_email_link.sql
create or replace function private.visit_by_token(p_token text, p_lock boolean default false)
returns app.visits
language plpgsql volatile set search_path = '' as $$
declare
  v app.visits;
  v_ended timestamptz;
  v_hash bytea := private.token_hash(coalesce(p_token, ''));
begin
  -- Index lookups in turn, not one OR: this runs for anon on every guest request.
  if p_lock then
    select * into v from app.visits where guest_token_hash = v_hash for update;
    if not found then
      select b.* into v from app.visit_link_tokens t join app.visits b on b.id = t.visit_id
      where t.token_hash = v_hash for update of b;
    end if;
    if not found then
      -- An appointment email's manage token: the visit its appointment turned into on the day, if it has.
      select b.* into v from app.appointment_manage_tokens m
      join app.appointments a on a.id = m.appointment_id and now() < a.ends_at
      join app.visits b on b.id = a.visit_id
      where m.token_hash = v_hash for update of b;
    end if;
  else
    select * into v from app.visits where guest_token_hash = v_hash;
    if not found then
      select b.* into v from app.visit_link_tokens t join app.visits b on b.id = t.visit_id
      where t.token_hash = v_hash;
    end if;
    if not found then
      select b.* into v from app.appointment_manage_tokens m
      join app.appointments a on a.id = m.appointment_id and now() < a.ends_at
      join app.visits b on b.id = a.visit_id
      where m.token_hash = v_hash;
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
  'The visit whose guest_token_hash, or whose mailed one-off link (app.visit_link_tokens), or whose not yet ended '
  'appointment''s mailed manage token matches p_token, locked FOR UPDATE when p_lock. Raises not_found for an '
  'unknown token and, identically, for a visit that ended (served, no_show, cancelled, removed, expired) more than '
  '12 hours ago.';

-- Kiosk check-in for a booked guest (#173, AC3): first name plus the last four digits of the phone they booked with.
-- Alternatives (rule 7): defaulted parameters on api.join_queue (rejected: it is anon-reachable, already carries 15
-- parameters and is redefined by every overlay, and a lookup is not a join) vs a device-only function (chosen: not
-- in the anon allowlist, so no change to the guest surface). It returns an api.join_result with a null token, so the
-- kiosk learns the ticket and nothing else: no appointment, no contact data, no link (I-7, I-13).
create table private.kiosk_lookup_failures (
  device_id uuid not null,
  at timestamptz not null default now()
);
create index kiosk_lookup_failures_idx on private.kiosk_lookup_failures (device_id, at);

create function api.kiosk_check_in(p_first_name text, p_phone_last4 text, p_idempotency_key uuid)
returns api.join_result
language plpgsql volatile security definer set search_path = '' as $$
declare
  d app.devices;
  v_first text := lower(btrim(coalesce(p_first_name, '')));
  v_hits uuid[];
  v app.visits;
  result api.join_result;
begin
  select * into d from app.devices x
  where x.auth_user_id = (select auth.uid()) and x.revoked_at is null and x.kind = 'kiosk';
  -- private.is_device also requires an active organization, as every other kiosk entry point does.
  if not found or not private.is_device(d.org_id, d.location_id) then
    raise exception 'not_found';
  end if;
  -- One lookup at a time per kiosk, so parallel requests cannot all read the same miss count and probe past the limit.
  perform pg_advisory_xact_lock(hashtextextended(d.id::text, 0));
  if p_idempotency_key is null or v_first = '' or length(v_first) > 60 or p_phone_last4 !~ '^[0-9]{4}$' then
    raise exception 'invalid_input';
  end if;
  delete from private.kiosk_lookup_failures where at < now() - interval '10 minutes';
  if (select count(*) from private.kiosk_lookup_failures where device_id = d.id) >= 10 then
    raise exception 'rate_limited';
  end if;

  -- Today's booked appointments at this kiosk's location whose guest has this first name and phone ending.
  select coalesce(array_agg(a.visit_id), '{}') into v_hits
  from app.appointments a
  where a.location_id = d.location_id and a.local_date = private.service_day(d.location_id)
    and a.status in ('booked', 'checked_in') and a.visit_id is not null
    and lower(split_part(btrim(a.guest_name), ' ', 1)) = v_first
    and right(regexp_replace(coalesce(a.guest_phone_e164, ''), '\D', '', 'g'), 4) = p_phone_last4;
  -- Nobody, or more than one person it could be: the same answer, so the desk sorts it out.
  -- A miss returns null rather than raising: a raise would roll the counted failure back.
  if cardinality(v_hits) <> 1 then
    insert into private.kiosk_lookup_failures (device_id) values (d.id);
    return null;
  end if;

  perform 1 from app.queues where id = (select x.queue_id from app.visits x where x.id = v_hits[1]) for update;
  select * into v from app.visits where id = v_hits[1] for update;
  if v.status = 'expected' then
    if not private.check_in_open(v) then
      raise exception 'check_in_not_allowed';
    end if;
    perform private.transition_core(v.id, 'check_in', v.version, p_idempotency_key, null, null, 'device', (select auth.uid()));
    select * into v from app.visits where id = v.id;
  elsif v.status not in ('waiting', 'called', 'serving') then
    insert into private.kiosk_lookup_failures (device_id) values (d.id);
    return null;
  end if;
  result.token := null;
  result.display_ticket := v.display_ticket;
  result.status := v.status;
  return result;
end $$;
comment on function api.kiosk_check_in(text, text, uuid) is
  'A paired kiosk checks in today''s booked guest at its own location by first name and the last four digits of the '
  'phone they booked with. Returns the ticket (display_ticket, status) and never a token or any contact data. Repeating '
  'it, or a guest already in the line, returns the same ticket and changes nothing. Returns null when nobody matches (also a '
  'name that matches two guests, or a cancelled or finished visit); each miss is counted. Raises invalid_input, '
  'rate_limited after 10 misses by one kiosk in 10 minutes, check_in_not_allowed before the check-in window (30 '
  'minutes before the start). Callable by a kiosk device only; any other caller gets not_found.';
revoke all on function api.kiosk_check_in(text, text, uuid) from public, anon;
grant execute on function api.kiosk_check_in(text, text, uuid) to authenticated, service_role;

-- Add to calendar from the email (#173, AC5). The confirmation and reminder emails already carry the details link
-- ({manage_url}: view, change, cancel). They now also carry {calendar_url}, the same page opened at its add-to-calendar
-- choices (a calendar file, Google, Outlook). A link rather than an attachment: it needs no new provider capability,
-- opens on any device, and the page builds the file from what it already shows. Only the platform default email
-- templates change; a business that edited its own keeps its text. The dispatcher fills {calendar_url} from the
-- one-off manage path, like {manage_url}; unset, the sentence drops out.
update app.notification_templates
set body = replace(body, '[Change or cancel your appointment: {manage_url}]',
                   '[Change or cancel your appointment: {manage_url}]' || E'\n[Add it to your calendar: {calendar_url}]'),
    version = version + 1
where org_id is null and queue_id is null and channel = 'email'
  and trigger in ('appointment_reminder', 'appointment_confirmed')
  and body like '%[Change or cancel your appointment: {manage_url}]%'
  and body not like '%{calendar_url}%';

-- Cancelling an appointment is not a "leave" the guest can take back (security review of #173). The cancel of an
-- appointment's visit is written as a guest cancel, which private.can_undo_leave accepted for 10 minutes: the guest
-- could cancel (freeing the slot and releasing a deposit) and then undo to be served anyway, and a manage token now
-- reaches that action too. A visit of a cancelled appointment can no longer be brought back by its guest.
-- redefines private.can_undo_leave from 20261102211109_guest_undo_leave.sql
create or replace function private.can_undo_leave(p_visit app.visits) returns boolean
language sql stable set search_path = '' as $$
  select p_visit.status = 'cancelled'
     and p_visit.service_day = private.service_day(p_visit.location_id)
     and exists (
       select 1 from app.visit_events e
       where e.id = (select max(x.id) from app.visit_events x where x.visit_id = p_visit.id)
         and e.type = 'cancel' and e.actor_kind = 'guest'
         and e.undone_by_event_id is null
         -- A called guest cannot leave and undo to dodge the no-show or the snooze limit.
         and e.from_status <> 'called'
         and e.occurred_at > now() - interval '10 minutes')
     -- One undo per visit, so leave/undo cannot be cycled to churn the line.
     and not exists (select 1 from app.visit_events u
                     where u.visit_id = p_visit.id and u.type = 'undo' and u.actor_kind = 'guest')
     -- An appointment cancelled by its guest stays cancelled: its slot and any deposit are already released.
     and not exists (select 1 from app.appointments a where a.visit_id = p_visit.id and a.status = 'cancelled')
$$;

notify pgrst, 'reload schema';
