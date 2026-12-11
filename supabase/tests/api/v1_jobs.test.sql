-- #274 AC5: an API key with visits:write can mark a job ready (a pharmacy or repair system, not a person),
-- and the job.ready webhook fires once. Read-only keys and other businesses' keys cannot.
begin;
\ir ../helpers/_setup.psql
select plan(8);
select tests.create_world();

create function tests.error_of(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  return sqlstate || ' ' || sqlerrm;
end $$;
grant execute on function tests.error_of(text) to anon;
create function tests.mk_key(p_name text, p_org text, p_scopes text[]) returns text language plpgsql as $$
declare plain text := 'qk_live_' || substr(md5(p_name), 1, 8) || '_' || md5(p_name || 'x');
begin
  insert into app.api_keys (org_id, name, prefix, secret_hash, scopes)
  values (tests.id(p_org), p_name, substr(md5(p_name), 1, 8), extensions.digest(plain, 'sha256'), p_scopes);
  return plain;
end $$;
create function tests.with_key(p_key text) returns void language plpgsql as $$
begin
  perform set_config('request.headers', json_build_object('x-api-key', p_key)::text, true);
end $$;
grant execute on function tests.with_key(text) to anon;

select tests.as_postgres();
delete from app.business_hours where location_id in (tests.id('loc_a'), tests.id('loc_b'));
delete from app.hours_exceptions where location_id in (tests.id('loc_a'), tests.id('loc_b'));
insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind) values
  (tests.new_id('jobs_a'), tests.id('org_a'), tests.id('loc_a'), 'Repairs', 'R', 'jobs');
select tests.new_visit('job1', 'jobs_a', 'Drop Dee');
update app.webhook_endpoints set event_types = array['visit.ready'], active = true where id = tests.id('webhook_a');
create table tests.k (name text primary key, plain text);
grant select on tests.k to anon;
insert into tests.k values
  ('w', tests.mk_key('w', 'org_a', array['visits:write', 'visits:read'])),
  ('r', tests.mk_key('r', 'org_a', array['visits:read'])),
  ('b', tests.mk_key('b', 'org_b', array['visits:write']));
create function tests.ver() returns int language sql security definer set search_path = '' as $$
  select version from app.visits where id = tests.id('job1') $$;
grant execute on function tests.ver() to anon;

select is((select status::text from app.visits where id = tests.id('job1')), 'dropped_off', 'the job starts dropped off');

select tests.as_anon();
select tests.with_key((select plain from tests.k where name = 'r'));
select is(tests.error_of(format($$ select api_v1.transition_visit(%L, 'ready', %s, gen_random_uuid()) $$, tests.id('job1'), tests.ver())),
  'P0001 insufficient_scope', 'a read-only key cannot mark a job ready');
select tests.with_key((select plain from tests.k where name = 'b'));
select is(tests.error_of(format($$ select api_v1.transition_visit(%L, 'ready', %s, gen_random_uuid()) $$, tests.id('job1'), tests.ver())),
  'P0001 not_found', 'another business''s key cannot see the job');

select tests.with_key((select plain from tests.k where name = 'w'));
select is((select status from api_v1.transition_visit(tests.id('job1'), 'ready', tests.ver(), tests.id('job1'))), 'ready',
  'a visits:write key marks the job ready');
select is((select status from api_v1.transition_visit(tests.id('job1'), 'ready', tests.ver() - 1, tests.id('job1'))), 'ready',
  'repeating it with the same idempotency key is a no-op');
select tests.as_postgres();
select is((select e.actor_kind::text from app.visit_events e where e.visit_id = tests.id('job1') and e.to_status = 'ready'), 'api_key',
  'the event records the API key as the actor');
select is((select count(*)::int from app.webhook_deliveries where endpoint_id = tests.id('webhook_a') and event_type = 'visit.ready'), 1,
  'the ready webhook fires once');
select is((select count(*)::int from app.notifications where visit_id = tests.id('job1') and template_key = 'ready'), 0,
  'no guest message here: the guest had no contact on this fixture, so none is queued (the alert path is tested in job_alerts)');

select * from finish();
rollback;
