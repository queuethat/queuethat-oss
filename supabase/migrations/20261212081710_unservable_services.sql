-- #303: warn when the two "who serves what" lists leave an active service with nobody.
--
-- Interface: a read, not an RPC. app.unservable_services is a security-invoker view, so it reads
-- under the caller's RLS (another org's rows never appear) and adds no entry point. The admin
-- services read could not carry it without re-deriving the rule in TypeScript (interface rule 2).

create view app.unservable_services with (security_invoker = true) as
select s.org_id, s.location_id, s.id as service_id
from app.services s
where s.active
  and s.merged_into_id is null
  -- Nothing restricts the service, so anyone can serve it: never flagged (a new location with
  -- no resources yet is not a problem to warn about).
  and (exists (select 1 from app.service_resources m where m.service_id = s.id)
       or exists (select 1 from app.resource_skills k
                  where k.org_id = s.org_id and k.location_id = s.location_id))
  and not exists (
    -- A resource that could serve it under both lists, as private.visit_eligible reads them.
    select 1
    from app.counters r
    where r.org_id = s.org_id and r.location_id = s.location_id
      and r.active and r.archived_at is null
      and (not exists (select 1 from app.service_resources m where m.service_id = s.id)
           or exists (select 1 from app.service_resources m
                      where m.service_id = s.id and m.counter_id = r.id))
      and (not exists (select 1 from app.resource_skills k where k.counter_id = r.id)
           or exists (select 1 from app.resource_skills k
                      where k.counter_id = r.id and k.service_id = s.id)));
comment on view app.unservable_services is
  'Active services that no active, non-archived counter or staff resource can serve, because the '
  'service''s "who can serve" list (app.service_resources) and the resources'' skills '
  '(app.resource_skills) leave nobody. Mirrors private.visit_eligible one resource at a time: '
  'Call next would never offer these guests. Services nothing restricts are never listed. '
  'Security invoker: rows follow the caller''s access to app.services.';
grant select on app.unservable_services to authenticated;
grant all on app.unservable_services to service_role;
