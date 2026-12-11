-- #274: drop-off and pickup jobs. A jobs line takes staff drop-offs only, walks dropped_off ->
-- in_progress -> ready -> served, and no waiting-visit rule (position, call_next, capacity) sees a job.
begin;
\ir ../helpers/_setup.psql
select plan(36);
select tests.create_world();
delete from app.business_hours where location_id in (tests.id('loc_a'), tests.id('loc_b'));
delete from app.hours_exceptions where location_id in (tests.id('loc_a'), tests.id('loc_b'));

insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind) values
  (tests.new_id('jobs_a'), tests.id('org_a'), tests.id('loc_a'), 'Repairs', 'R', 'jobs'),
  (tests.new_id('jobs_b'), tests.id('org_b'), tests.id('loc_b'), 'Other repairs', 'R', 'jobs');
select tests.new_id(k) from unnest(array['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9']) k;

create function tests.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then return sqlerrm;
end $$;
create function tests.drop_off(p_queue text, p_name text, p_key text) returns uuid language plpgsql as $$
declare r api.join_result;
begin
  r := api.join_queue(tests.id(p_queue), null, p_name, '+14155550101', null, 1, 'en', tests.id(p_key));
  return (select v.id from app.staff_visits v where v.queue_id = tests.id(p_queue) and v.display_ticket = r.display_ticket
          order by v.joined_at desc limit 1);
end $$;
create function tests.reason(p_queue text) returns text language sql security definer set search_path = '' as $$
  select private.queue_not_accepting_reason(tests.id(p_queue))
$$;
create function tests.ver(p_visit uuid) returns int language sql as $$
  select version from app.visits where id = p_visit
$$;
grant execute on function tests.err(text), tests.drop_off(text, text, text), tests.ver(uuid), tests.reason(text) to authenticated, anon, service_role;

-- Who may drop off.
select tests.act_as('anon');
select is(tests.reason('jobs_a'), 'closed', 'a guest sees a jobs line as closed');
select is(tests.err($$ select api.join_queue(tests.id('jobs_a'), null, 'Guest', '+14155550102', null, 1, 'en', tests.id('k9')) $$),
  'queue_not_accepting', 'a guest cannot join a jobs line');
select tests.act_as('staff');
select is(tests.reason('jobs_a'), null, 'staff of the location see it accepting');
select tests.act_as('other_owner');
select is(tests.reason('jobs_a'), 'closed', 'staff of another org see it closed');
select is(tests.err($$ select tests.drop_off('jobs_a', 'Cross tenant', 'k8') $$), 'queue_not_accepting', 'cross-tenant drop-off is refused');
select is(tests.err($$ select tests.drop_off('jobs_b', 'Cross tenant', 'k8') $$), 'ok', 'the other org drops off in its own line');

-- Drop off.
select tests.act_as('staff');
create temp table t_ids (name text primary key, id uuid);
grant all on t_ids to authenticated;
insert into t_ids select 'j1', tests.drop_off('jobs_a', 'Dana', 'k1');
select is((select status::text from app.visits where id = (select id from t_ids where name = 'j1')), 'dropped_off',
  'a drop-off starts as dropped_off, not waiting');
select is(tests.drop_off('jobs_a', 'Dana again', 'k1'), (select id from t_ids where name = 'j1'), 'repeating the key returns the same job');
select is((select allowed_actions::text from app.staff_visits where id = (select id from t_ids where name = 'j1')), '{cancel,remove,work,ready}', 'allowed actions from dropped_off');
select is(tests.err($$ select api.transition_visit((select id from t_ids where name = 'j1'), 'call', 0, tests.id('k2')) $$),
  'illegal_transition', 'a job cannot be called');

-- Work it.
select is((api.transition_visit((select id from t_ids where name = 'j1'), 'work', 0, tests.id('k4'))).status::text, 'in_progress', 'work: in progress');
select is(tests.err($$ select api.transition_visit((select id from t_ids where name = 'j1'), 'pickup', 1, tests.id('k5')) $$),
  'illegal_transition', 'cannot pick up what is not ready');
select is((api.transition_visit((select id from t_ids where name = 'j1'), 'ready', 1, tests.id('k5'))).status::text, 'ready', 'ready');
select is((api.transition_visit((select id from t_ids where name = 'j1'), 'reopen', 2, tests.id('k6'))).status::text, 'in_progress', 'reopen goes back to in progress');
select is((api.transition_visit((select id from t_ids where name = 'j1'), 'ready', 3, tests.id('k7'))).status::text, 'ready', 'ready again');
select is((api.transition_visit((select id from t_ids where name = 'j1'), 'pickup', 4, tests.id('k2'))).status::text, 'served', 'pickup: served');
select isnt((select finished_at from app.visits where id = (select id from t_ids where name = 'j1')), null, 'pickup sets finished_at');
select is((select array_agg(type order by id) from app.visit_events where visit_id = (select id from t_ids where name = 'j1'))::text,
  '{joined,work,ready,reopen,ready,pickup}', 'every step wrote an event (I-1)');

-- A walk-in line cannot use job actions.
select tests.as_postgres();
select tests.new_visit('w1', 'queue_a');
select tests.act_as('staff');
select is(tests.err($$ select api.transition_visit(tests.id('w1'), 'ready', 0, tests.id('k3')) $$), 'illegal_transition', 'a walk-in line rejects ready');
select is(tests.err($$ select api.transition_visit(tests.id('w1'), 'work', 0, tests.id('k3')) $$), 'illegal_transition', 'a walk-in line rejects work');

-- Jobs are invisible to waiting rules.
select tests.act_as('staff');
insert into t_ids select 'j2', tests.drop_off('jobs_a', 'Lee', 'k9');
select api.transition_visit((select id from t_ids where name = 'j2'), 'work', 0, tests.id('k8'));
select tests.as_postgres();
select is((select count(*)::int from app.visits where queue_id = tests.id('jobs_a') and status = 'waiting'), 0, 'no job is ever waiting');
select private.rollover(now() + interval '3 days');
select is((select status::text from app.visits where id = tests.id('w1')), 'expired', 'the rollover still closes walk-ins');
select is((select status::text from app.visits where id = (select id from t_ids where name = 'j2')), 'in_progress',
  'an open job survives the service-day rollover');

-- A job nobody collects expires after the line's hold.
select is(private.expire_stale_jobs(now() + interval '3 days'), 0, 'a job inside its hold is kept');
select is(private.expire_stale_jobs(now() + interval '15 days'), 2, 'jobs idle past the hold expire, in every tenant''s line');
select is((select status::text from app.visits where id = (select id from t_ids where name = 'j2')), 'expired', 'and is marked expired');
select is(private.expire_stale_jobs(now() + interval '15 days'), 0, 'running it again changes nothing');

-- Review findings: no moves in or out of a jobs line, no bookings into one, kind lock counts bookings.
select throws_ok($$ select private.set_actor('staff', null, 'transferred'); update app.visits set queue_id = tests.id('jobs_a') where id = tests.id('w1') $$,
  'P0001', 'illegal_transition', 'a walk-in cannot be moved into a jobs line');
select throws_ok($$ select private.set_actor('staff', null, 'transferred'); update app.visits set queue_id = tests.id('queue_a') where id = (select id from t_ids where name = 'j2') $$,
  'P0001', 'illegal_transition', 'a job cannot be moved out of its line');
select throws_ok($$ insert into app.appointments (org_id, location_id, service_id, queue_id, starts_at, ends_at, local_date, guest_name, guest_phone_e164, source, idempotency_key)
  values (tests.id('org_a'), tests.id('loc_a'), tests.id('service_a'), tests.id('jobs_a'), now() + interval '1 day', now() + interval '1 day 20 minutes', current_date + 1, 'Bo', '+15551230001', 'guest', gen_random_uuid()) $$,
  'P0001', 'invalid_input', 'an appointment cannot target a jobs line');
insert into app.appointments (org_id, location_id, service_id, queue_id, starts_at, ends_at, local_date, guest_name, guest_phone_e164, source, idempotency_key)
  values (tests.id('org_a'), tests.id('loc_a'), tests.id('service_a'), tests.id('queue_a'), now() + interval '1 day', now() + interval '1 day 20 minutes', current_date + 1, 'Bo', '+15551230001', 'guest', gen_random_uuid());
select throws_ok($$ update app.queues set kind = 'jobs' where id = tests.id('queue_a') $$, 'P0001', 'queue_kind_locked', 'a line with a booking cannot become a jobs line');

-- Labels (#273): built-in defaults, and a business can rename the job states.
select is(private.status_label('{}', 'in_progress', 'de'), 'In Arbeit', 'a job state has a built-in label in each language');
select lives_ok($$ update app.locations set status_labels = '{"ready": {"en": "Car ready"}}' where id = tests.id('loc_a') $$,
  'a location can rename the ready state');
select is(private.status_label((select status_labels from app.locations where id = tests.id('loc_a')), 'ready', 'en'), 'Car ready',
  'and the rename is what guests see');

-- Kind lock.
select throws_ok($$ update app.queues set kind = 'general' where id = tests.id('jobs_a') $$, 'P0001', 'queue_kind_locked',
  'a line with visits keeps its kind');
select lives_ok($$ update app.queues set kind = 'jobs' where id = tests.id('queue_a') and false $$, 'noop update is fine');
select * from finish();
rollback;
