-- #278: anonymous (number-only) tickets. A queue can issue tickets that carry no name: the guest is
-- called by ticket number on every surface (console, TV board, announcements, printed slip).
--
-- One rule owner: a BEFORE trigger on app.visits drops the name of any visit that is created in, or
-- moved into, an anonymous queue. Every entry point (online, kiosk, staff add, API, SMS, voice, a
-- booking that materializes, a transfer) goes through it, so no caller can forget the rule and
-- private.join_core needs no change. Phone and email stay optional, for alerts only.

alter table app.queues add column anonymous_tickets boolean not null default false;
comment on column app.queues.anonymous_tickets is
  'Number-only tickets (#278): visits in this queue never store a guest name, whatever the entry '
  'point sends; the guest is called by ticket number. Applies to visits created in or moved into the '
  'queue after it is turned on. Phone and email stay optional.';

create function private.anonymize_ticket() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.guest_name is not null
     and exists (select 1 from app.queues q where q.id = new.queue_id and q.anonymous_tickets) then
    new.guest_name := null;
  end if;
  return new;
end $$;
comment on function private.anonymize_ticket() is
  'Trigger on app.visits: a visit inserted into, or moved into, a queue with anonymous_tickets keeps '
  'no guest name. Silent (the name is dropped, not refused) so an older client still gets a ticket.';
revoke all on function private.anonymize_ticket() from public, anon, authenticated;

create trigger anonymize_ticket before insert or update of queue_id, guest_name on app.visits
  for each row execute function private.anonymize_ticket();

-- The join page and kiosk learn the setting so they can skip the name field.
alter type api.public_queue add attribute anonymous_tickets boolean;

-- redefines api.get_location_public from 20261129082024_drop_sms_enabled.sql
-- The change: each queue row carries q.anonymous_tickets.
CREATE OR REPLACE FUNCTION api.get_location_public(p_location_slug text)
 RETURNS api.location_public
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  l app.locations;
  result api.location_public;
begin
  select * into l from app.locations where slug = p_location_slug;
  if not found then
    select loc.* into l
    from app.slug_redirects r join app.locations loc on loc.id = r.location_id
    where r.old_slug = p_location_slug;
  end if;
  if l.id is null or private.org_pending_deletion(l.org_id) then
    raise exception 'not_found';
  end if;

  select l.id, l.name, l.slug, l.tz, l.address, l.contact,
         coalesce(array_agg(row(
           q.id, q.name, q.manual_state, r.reason is null, r.reason,
           (select count(*)::int from app.visits v where v.queue_id = q.id and v.status = 'waiting'),
           e.eta_state, e.eta_low, e.eta_high, q.pulse_id,
           array(select row(s.id, s.name, s.description)::api.public_service
                 from app.queue_services qs
                 join app.services s on s.id = qs.service_id
                 where qs.queue_id = q.id and s.active
                 order by s.sort_order, s.name),
           q.anonymous_tickets
         )::api.public_queue order by q.sort_order, q.name) filter (where q.id is not null),
         '{}'),
         l.country_code,
         (select s.turnstile_site_key from private.deployment_settings s),
         (select o.retention_days from app.organizations o where o.id = l.org_id),
         exists (select 1 from app.routing_rules rr join app.queues tq on tq.id = rr.target_queue_id and tq.archived_at is null
                 where rr.location_id = l.id and rr.active),
         (select jsonb_strip_nulls(jsonb_build_object(
                   'name', p.officer_name, 'email', p.email,
                   'phone', case when p.notice_prefs ->> 'show_phone' = 'true' then p.phone end))
          from app.org_privacy p where p.org_id = l.org_id),
         private.location_capabilities(l.id)
  into result
  from (select 1) one
  left join app.queues q on q.location_id = l.id and q.archived_at is null
  -- This page is the online entry point, so the hourly online ceiling counts as not accepting.
  left join lateral (
    select coalesce(private.queue_not_accepting_reason(q.id),
                    case when app.online_joins_paused_until(q) is not null then 'online_full' end) as reason
  ) r on true
  left join lateral private.queue_eta(q.id) e on true;
  return result;
end $function$;

comment on function api.get_location_public(text) is
  'Public view of a location by its slug (or a redirected old slug; slug is always the current '
  'one): name, contact, country (null when not set), and each non-archived queue with its '
  'accepting state and reason, waiting count, ETA for someone joining now, pulse topic, '
  'active services and anonymous_tickets (true: the queue issues number-only tickets, so the join '
  'form asks no name and any name sent is dropped). Reasons are those of queue_not_accepting_reason, then ''online_full'' when '
  'the queue reached its hourly online-join ceiling (join_queue would refuse it with '
  'rate_limited, DETAIL queue_total); staff can still add guests then. captcha_site_key is the '
  'Turnstile site key when online joins need a pass (api.issue_join_pass), else null. Contains '
  'no guest data. retention_days is how long the business keeps guest contact details. routing is true when the location has an active routing rule aimed at a live queue: the join page then offers a service picker and joins the location rather than a queue (api.join_queue with p_location_id). capabilities is {"<capability>": boolean} from private.location_capabilities, the one answer screens use for what the plan and setup allow (today: texting). Raises not_found for an unknown slug. privacy_contact is {name, email, phone?} of the business''s privacy officer for the guest privacy notice (phone only when the business chose to show it), or null when none is recorded.';

notify pgrst, 'reload schema';
