-- One capability list per location (audit C-3, #175). The database resolves what a location can do from
-- the plan's entitlements plus setup state, and every screen reads the one answer instead of deciding for
-- itself what a plan allows. Expand-only: a new private function, one trailing attribute on
-- api.location_public (clients ignore unknown fields), and visit_text_states gains a 'texting_off' value.
-- Alternatives (rule 7): each screen reads entitlements itself (rejected: that is how the phone field
-- promised texts on a plan with none, and each new plan feature repeats the bug); a plan table in the
-- web app (rejected: duplicates the resolver, and a deployment that sells plans could not change it).

create function private.location_capabilities(p_location_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    -- texting: the business switched text messages on and its plan allows paid channels
    'texting', private.channel_enabled(l.org_id, 'sms') and private.entitled(l.org_id, 'paid_channels')
  )
  from app.locations l
  where l.id = p_location_id
$$;
revoke all on function private.location_capabilities(uuid) from public, anon, authenticated;
comment on function private.location_capabilities(uuid) is
  'What the location can do, as {"<capability>": boolean}: texting. Resolved from the org''s entitlements '
  'and setup state; null for an unknown location. The one place that decides; add a key here and the '
  'screens read it through api.get_location_public(...).capabilities.';

alter type api.location_public add attribute capabilities jsonb;

-- redefines api.get_location_public from 20261122085036_location_services_switch.sql
-- The changes: sms_enabled now also needs a plan that allows paid channels, and capabilities is appended.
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
                 order by s.sort_order, s.name)
         )::api.public_queue order by q.sort_order, q.name) filter (where q.id is not null),
         '{}'),
         l.country_code,
         (select s.turnstile_site_key from private.deployment_settings s),
         (select o.retention_days from app.organizations o where o.id = l.org_id),
         exists (select 1 from app.routing_rules rr join app.queues tq on tq.id = rr.target_queue_id and tq.archived_at is null
                 where rr.location_id = l.id and rr.active),
         (private.location_capabilities(l.id) ->> 'texting')::boolean,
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
  'accepting state and reason, waiting count, ETA for someone joining now, pulse topic and '
  'active services. Reasons are those of queue_not_accepting_reason, then ''online_full'' when '
  'the queue reached its hourly online-join ceiling (join_queue would refuse it with '
  'rate_limited, DETAIL queue_total); staff can still add guests then. captcha_site_key is the '
  'Turnstile site key when online joins need a pass (api.issue_join_pass), else null. Contains '
  'no guest data. retention_days is how long the business keeps guest contact details. routing is true when the location has an active routing rule aimed at a live queue: the join page then offers a service picker and joins the location rather than a queue (api.join_queue with p_location_id). sms_enabled is true when the business can text guests (the join page offers the text opt-in only then); capabilities is {"<capability>": boolean} from private.location_capabilities, the one answer screens use for what the plan and setup allow (today: texting). Raises not_found for an unknown slug. privacy_contact is {name, email, phone?} of the business''s privacy officer for the guest privacy notice (phone only when the business chose to show it), or null when none is recorded.';

-- redefines api.visit_text_states from 20261109143109_queue_scope_staff_reads.sql
-- The change: 'texting_off' (the location cannot text at all) is told apart from 'no_consent' (this guest never agreed).
create or replace function api.visit_text_states(p_location_id uuid) returns table (visit_id uuid, text_state text)
language sql stable security definer set search_path = '' as $$
  select v.id,
         case
           when coalesce(v.guest_phone_e164, gc.value) is null then 'none'
           when not coalesce((private.location_capabilities(v.location_id) ->> 'texting')::boolean, false) then 'texting_off'
           when exists (select 1 from app.suppressions sp
                        where sp.org_id = v.org_id and sp.channel = 'sms'
                          and sp.value = coalesce(v.guest_phone_e164, gc.value)) then 'opted_out'
           when coalesce((select c.status = 'granted' and c.revoked_at is null
                          from app.consents c
                          where c.contact_id = v.contact_id and c.channel = 'sms' and c.purpose = 'transactional'
                          order by c.captured_at desc limit 1), false) then 'on'
           else 'no_consent'
         end
  from app.visits v
  left join app.guest_contacts gc on gc.org_id = v.org_id and gc.id = v.contact_id and gc.channel = 'phone'
  where v.location_id = p_location_id
    and private.has_queue_access(v.org_id, v.queue_id, 'staff')
    and v.status in ('expected', 'waiting', 'called', 'serving')
$$;

comment on function api.visit_text_states(uuid) is
  'Per live visit of the location: none (no number), texting_off (the location cannot text: not switched on or not in the plan), on (granted sms consent), no_consent, or opted_out (the number texted STOP; staff cannot override). Staff of the location; other callers see no rows.';

notify pgrst, 'reload schema';
