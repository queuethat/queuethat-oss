-- Two small follow-ups to the setup wizard (#172, #175).
-- 1. The public location payload loses sms_enabled: capabilities.texting is the one answer for what
--    a location can do, so the duplicate field goes (no legacy fields before launch).
-- 2. An owner or admin may rename their business (organizations.name), so Back in the setup wizard
--    edits the business it already made instead of creating another. The organizations_update policy
--    still limits who; this only adds the column grant.

-- redefines api.get_location_public from 20261129072030_location_capabilities.sql
-- The change: the sms_enabled column is no longer selected.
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
  'no guest data. retention_days is how long the business keeps guest contact details. routing is true when the location has an active routing rule aimed at a live queue: the join page then offers a service picker and joins the location rather than a queue (api.join_queue with p_location_id). capabilities is {"<capability>": boolean} from private.location_capabilities, the one answer screens use for what the plan and setup allow (today: texting). Raises not_found for an unknown slug. privacy_contact is {name, email, phone?} of the business''s privacy officer for the guest privacy notice (phone only when the business chose to show it), or null when none is recorded.';


alter type api.location_public drop attribute sms_enabled;

grant update (name) on app.organizations to authenticated;

notify pgrst, 'reload schema';
