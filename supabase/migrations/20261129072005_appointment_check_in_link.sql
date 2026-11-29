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
-- the on-the-day actions (check in, on my way, a bit more time). It still dies when the appointment ends.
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

-- redefines private.visit_by_token from 20261025001800_guest_rpcs.sql
create or replace function private.visit_by_token(p_token text, p_lock boolean default false)
returns app.visits
language plpgsql volatile set search_path = '' as $$
declare
  v app.visits;
  v_hash bytea := private.token_hash(coalesce(p_token, ''));
  v_ended timestamptz;
begin
  if p_lock then
    select * into v from app.visits where guest_token_hash = v_hash for update;
  else
    select * into v from app.visits where guest_token_hash = v_hash;
  end if;
  if not found then
    -- An appointment email's manage token: the visit its appointment turned into on the day, if it has.
    if p_lock then
      select x.* into v from app.visits x
      where x.id = (select a.visit_id from app.appointment_manage_tokens m
                    join app.appointments a on a.id = m.appointment_id
                    where m.token_hash = v_hash and now() < a.ends_at) for update;
    else
      select x.* into v from app.visits x
      where x.id = (select a.visit_id from app.appointment_manage_tokens m
                    join app.appointments a on a.id = m.appointment_id
                    where m.token_hash = v_hash and now() < a.ends_at);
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
  'The visit whose guest_token_hash matches p_token, or the visit of the not yet ended appointment whose '
  'one-off email manage token matches, locked FOR UPDATE when p_lock. Raises not_found for an unknown token '
  'and, identically, for a visit that ended (served, no_show, cancelled, removed, expired) more than 12 hours ago.';

notify pgrst, 'reload schema';
