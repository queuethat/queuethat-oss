-- #179 (X-6): "I need more time" is not offered to the last guest in the line: nobody is behind.
begin;
\ir ../helpers/_setup.psql
select plan(5);
select tests.create_world();

delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
insert into app.queues (id, org_id, location_id, name, ticket_prefix, grace_minutes, no_show_warning_seconds,
                        max_snoozes) values
  (tests.new_id('queue_s'), tests.id('org_a'), tests.id('loc_a'), 'Snooze', 'S', 5, 60, 2);

create table tests.tokens (name text primary key, token text);
grant select on all tables in schema tests to anon, authenticated;
grant insert on tests.tokens to anon;
select set_config('request.headers', '{"x-real-ip": "198.51.100.90"}', true);

select tests.as_postgres();
create function tests.status(p_name text) returns api.visit_status
language sql as $$ select api.get_visit_status((select token from tests.tokens where name = p_name)) $$;
grant execute on all functions in schema tests to anon;
select tests.as_anon();
insert into tests.tokens (name, token)
  select n, (api.join_queue(tests.id('queue_s'), null, initcap(n), null, null, 1, 'en', gen_random_uuid())).token
  from unnest(array['first', 'second']) n;

select ok('need_more_time' = any ((tests.status('first')).guest_actions),
  'with a guest behind, the first guest is offered need_more_time');
select ok(not 'need_more_time' = any ((tests.status('second')).guest_actions),
  'the last guest in the line is not offered it');
select ok('leave' = any ((tests.status('second')).guest_actions), 'and keeps the other actions');

-- Cross-queue: a guest alone in a second queue is last there, even with others elsewhere.
select tests.as_postgres();
insert into app.queues (id, org_id, location_id, name, ticket_prefix, grace_minutes, no_show_warning_seconds,
                        max_snoozes) values
  (tests.new_id('queue_t'), tests.id('org_a'), tests.id('loc_a'), 'Other', 'T', 5, 60, 2);
select tests.as_anon();
insert into tests.tokens (name, token)
  select 'solo', (api.join_queue(tests.id('queue_t'), null, 'Solo', null, null, 1, 'en', gen_random_uuid())).token;
select ok(not 'need_more_time' = any ((tests.status('solo')).guest_actions), 'a guest alone in a line is not offered it');
select ok('need_more_time' = any ((tests.status('first')).guest_actions), 'and does not change the other line');

select * from finish();
rollback;
