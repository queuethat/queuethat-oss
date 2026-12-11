-- #280: skills (app.resource_skills), service target waits and api.call_next(..., 'for_me').
begin;
\ir ../helpers/_setup.psql
select plan(29);
select tests.create_world();

-- Two lines at location A, three services. queue_a is archived so its fixture guest stays out.
update app.queues set archived_at = now() where id = tests.id('queue_a');
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values
  (tests.new_id('qx'), tests.id('org_a'), tests.id('loc_a'), 'Prescriptions', 'X'),
  (tests.new_id('qy'), tests.id('org_a'), tests.id('loc_a'), 'Vaccines', 'Y');
insert into app.services (id, org_id, location_id, name) values
  (tests.new_id('sx'), tests.id('org_a'), tests.id('loc_a'), 'Prescriptions'),
  (tests.new_id('sy'), tests.id('org_a'), tests.id('loc_a'), 'Vaccines');
insert into app.queue_services (org_id, location_id, queue_id, service_id) values
  (tests.id('org_a'), tests.id('loc_a'), tests.id('qx'), tests.id('sx')),
  (tests.id('org_a'), tests.id('loc_a'), tests.id('qy'), tests.id('sy'));

-- A guest of service p_svc in line p_queue who joined p_mins minutes ago.
create function tests.guest(p_name text, p_queue text, p_svc text, p_mins int) returns void
language plpgsql as $$
begin
  perform tests.new_visit(p_name, p_queue, p_name);
  perform private.set_actor('system', null);
  update app.visits set service_id = tests.id(p_svc), joined_at = now() - make_interval(mins => p_mins)
  where id = tests.id(p_name);
end $$;
create function tests.call(p_actor text, p_queue text, p_counter text, p_key text, p_mode text default 'for_me')
returns text
language plpgsql as $$
declare
  v api.visit_row;
  k uuid := tests.new_id(p_key);
  q uuid := tests.id(p_queue);
  c uuid := tests.id(p_counter);
begin
  perform tests.act_as(p_actor);
  v := api.call_next(q, c, k, p_mode);
  perform tests.as_postgres();
  return v.guest_name;
end $$;

-- AC3: without skills or targets, the longest wait across both lines goes first.
select tests.guest('x10', 'qx', 'sx', 10);
select tests.guest('y20', 'qy', 'sy', 20);
select tests.guest('y5', 'qy', 'sy', 5);
select tests.guest('x2', 'qx', 'sx', 2);
select is(tests.call('staff', 'qx', null, 'k1'), 'y20', 'AC3: for_me takes the longest wait, from the other line');
select is(tests.call('staff', 'qx', null, 'k2'), 'x10', 'AC3: then the next longest');
-- AC1: the default mode is today's per-line call.
select is(tests.call('staff', 'qx', null, 'k3', 'queue'), 'x2', 'AC1: mode queue stays on its line');
select tests.new_id('k4');
select tests.act_as('staff');
select is((api.call_next(tests.id('qy'), null, tests.id('k4'))).guest_name, 'y5',
  'AC1: the three-argument call is mode queue');
select tests.as_postgres();
select is(tests.call('staff', 'qx', null, 'k5'), null, 'nobody left: null');

-- AC5: repeating a key returns the first result and calls nobody else.
select tests.guest('r1', 'qx', 'sx', 3);
select tests.guest('r2', 'qy', 'sy', 1);
select is(tests.call('staff', 'qy', null, 'k6'), 'r1', 'AC5: first call');
select is(tests.call('staff', 'qy', null, 'k6'), 'r1', 'AC5: same key, same guest');
select is((select status::text from app.visits where id = tests.id('r2')), 'waiting', 'AC5: the replay called nobody');
select is(tests.call('staff', 'qy', null, 'k7'), 'r2', 'drain');

-- AC3 weighting: wait minus the service's target wait.
update app.services set target_wait_minutes = 5 where id = tests.id('sx');
update app.services set target_wait_minutes = 30 where id = tests.id('sy');
select tests.guest('tx12', 'qx', 'sx', 12);
select tests.guest('ty20', 'qy', 'sy', 20);
select is(tests.call('staff', 'qx', null, 'k8'), 'tx12', 'AC3: 7 min past target beats 10 min inside it');
select is(tests.call('staff', 'qx', null, 'k9'), 'ty20', 'then the other');
update app.services set target_wait_minutes = null where id in (tests.id('sx'), tests.id('sy'));

-- A priority class counts its offset as extra wait.
select tests.guest('p5', 'qy', 'sy', 5);
select tests.guest('n10', 'qx', 'sx', 10);
update app.visits set priority_class_id = tests.id('prio_a') where id = tests.id('p5');
select is(tests.call('staff', 'qx', null, 'k10'), 'p5', 'priority (15 min offset) goes ahead of a 10 min wait');
select is(tests.call('staff', 'qx', null, 'k11'), 'n10', 'then the other');

-- Each line keeps its own order: a guest moved to the front of a line is that line's candidate.
select tests.guest('m30', 'qx', 'sx', 30);
select tests.guest('m1', 'qx', 'sx', 1);
select tests.guest('o20', 'qy', 'sy', 20);
update app.visits set sort_key = 0 where id = tests.id('m1');
select is(tests.call('staff', 'qx', null, 'k12'), 'o20', 'the line''s own next (moved to front, 1 min) competes, not its longest wait');
select is(tests.call('staff', 'qx', null, 'k13'), 'm1', 'then that line''s order is kept');
select is(tests.call('staff', 'qx', null, 'k14'), 'm30', 'drain');

-- AC2: skills. The staff member's staff resource serves Prescriptions only.
insert into app.counters (id, org_id, location_id, label, kind, member_user_id)
values (tests.new_id('res_sam'), tests.id('org_a'), tests.id('loc_a'), 'Sam', 'staff', tests.id('staff'));
insert into app.resource_skills (org_id, location_id, counter_id, service_id)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('res_sam'), tests.id('sx'));
select tests.guest('sy30', 'qy', 'sy', 30);
select tests.guest('sx1', 'qx', 'sx', 1);
select is(tests.call('staff', 'qy', null, 'k15'), 'sx1', 'AC2: a Prescriptions-only person skips the longer Vaccines wait');
select is(tests.call('staff', 'qy', null, 'k16'), null, 'AC2: and never receives the Vaccines guest');
select is(tests.call('staff', 'qy', null, 'k17', 'queue'), null, 'AC2: not by the line''s own Call next either');
select is(tests.call('manager', 'qy', null, 'k18'), 'sy30', 'someone without skills serves everything');

-- A counter's skills apply too, together with the person's.
insert into app.resource_skills (org_id, location_id, counter_id, service_id)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('counter_pair'), tests.id('sy'));
select tests.guest('cx', 'qx', 'sx', 5);
select is(tests.call('staff', 'qx', 'counter_pair', 'k19'), null,
  'a Vaccines-only counter and a Prescriptions-only person serve nobody together');
select is(tests.call('manager', 'qx', 'counter_pair', 'k20'), null, 'the counter alone refuses Prescriptions');
select is(tests.call('staff', 'qx', null, 'k21'), 'cx', 'without the counter the person serves it');

-- Invalid mode.
select tests.act_as('staff');
select throws_ok($$ select api.call_next(tests.id('qx'), null, gen_random_uuid(), 'everyone') $$,
  'P0001', 'invalid_input', 'an unknown mode is invalid_input');

-- AC7: cross tenant and queue scope.
select tests.act_as('other_owner');
select throws_ok($$ select api.call_next(tests.id('qx'), null, gen_random_uuid(), 'for_me') $$,
  'P0001', 'not_found', 'AC7: another org gets not_found');
select tests.as_postgres();
delete from app.resource_skills where counter_id = tests.id('res_sam');
update app.organizations set scope_staff_to_lines = true where id = tests.id('org_a');
update app.memberships set queue_ids = array[tests.id('qx')] where org_id = tests.id('org_a') and user_id = tests.id('staff');
select tests.guest('scoped_y', 'qy', 'sy', 40);
select tests.guest('scoped_x', 'qx', 'sx', 1);
select is(tests.call('staff', 'qx', null, 'k22'), 'scoped_x', 'AC7: for_me skips lines outside the caller''s scope');

-- AC6 reports: share called within target, per service.
select tests.as_postgres();
update app.services set target_wait_minutes = 10 where id = tests.id('sx');
select tests.act_as('manager');
select is((select (called, within_target) from api.service_target_stats(tests.id('loc_a'),
             private.service_day(tests.id('loc_a')), private.service_day(tests.id('loc_a')))
           where service_id = tests.id('sx'))::text,
  (select (count(*)::int, (count(*) filter (where called_at - joined_at <= interval '10 minutes'))::int)
   from app.visits where service_id = tests.id('sx') and called_at is not null)::text,
  'AC6: called and within-target counts per service');
select tests.act_as('staff');
select throws_ok($$ select * from api.service_target_stats(tests.id('loc_a'), current_date, current_date) $$,
  '42501', null, 'reports need a manager');
select tests.act_as('other_owner');
select throws_ok($$ select * from api.service_target_stats(tests.id('loc_a'), current_date, current_date) $$,
  'P0001', 'not_found', 'cross tenant: not_found');

select * from finish();
rollback;
