-- #176: api.get_location_open_state, the console's one answer to "is this line taking guests, why
-- not, and should staff open or close them now".
begin;
\ir ../helpers/_setup.psql
select plan(15);
select tests.create_world();

delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values
  (tests.new_id('queue_o1'), tests.id('org_a'), tests.id('loc_a'), 'First', 'F'),
  (tests.new_id('queue_o2'), tests.id('org_a'), tests.id('loc_a'), 'Second', 'G');
grant select on all tables in schema tests to authenticated;

-- Hours that make "now" any minute offset from the local closing (or opening) time, every weekday.
create function tests.set_hours(p_open_offset interval, p_close_offset interval) returns void
language plpgsql as $$
declare
  local_now timestamp := now() at time zone 'America/New_York';
  d int;
begin
  delete from app.business_hours where location_id = tests.id('loc_a');
  for d in 0..6 loop
    insert into app.business_hours (org_id, location_id, weekday, opens, closes)
    values (tests.id('org_a'), tests.id('loc_a'), d,
            (local_now + p_open_offset)::time, (local_now + p_close_offset)::time);
  end loop;
end $$;

create table tests.snap (name text, q uuid, m text, a boolean, r text, o boolean, s text);
grant insert on tests.snap to authenticated;

-- Open now, closing in two hours, everything open: nothing to suggest.
select tests.as_postgres();
select tests.set_hours(interval '-2 hours', interval '2 hours');
select tests.act_as('staff');
insert into tests.snap select 's1', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select count(*)::int from tests.snap where name = 's1'),
  (select count(*)::int from app.queues where location_id = tests.id('loc_a') and archived_at is null),
  'one row per line');
select ok((select bool_and(a and r is null and o and s is null) from tests.snap where name = 's1'),
  'inside hours and open: accepting, no reason, no suggestion');

-- Closing in ten minutes with lines still open: suggest closing.
select tests.set_hours(interval '-2 hours', interval '10 minutes');
select tests.act_as('staff');
insert into tests.snap select 's2', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select distinct s from tests.snap where name = 's2'), 'close_all', 'closing time is near and lines are open: close_all');

-- Closed ten minutes ago: closed by hours, lines still open, still within three hours: close_all.
select tests.set_hours(interval '-5 hours', interval '-10 minutes');
select tests.act_as('staff');
insert into tests.snap select 's3', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select ok((select bool_and(not a and r = 'outside_hours' and not o) from tests.snap where name = 's3'),
  'after closing the reason is outside_hours although staff left the line open');
select is((select distinct s from tests.snap where name = 's3'), 'close_all', 'and the console is asked to suggest closing');

-- Staff closed one line: its reason is closed (staff), not outside_hours.
update app.queues set manual_state = 'closed' where id = tests.id('queue_o1');
select tests.act_as('staff');
insert into tests.snap select 's4', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select r from tests.snap where name = 's4' and q = tests.id('queue_o1')), 'closed', 'closed by staff reports closed');
select is((select r from tests.snap where name = 's4' and q = tests.id('queue_o2')), 'outside_hours', 'the other line reports outside_hours');

-- Opens in ten minutes, a line staff closed: suggest opening.
select tests.set_hours(interval '10 minutes', interval '8 hours');
update app.queues set manual_state = 'open' where id = tests.id('queue_o2');
select tests.act_as('staff');
insert into tests.snap select 's5', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select distinct s from tests.snap where name = 's5'), 'open_all', 'opening time is near and a line is closed: open_all');

-- Opened ten minutes ago, a line staff left closed: suggest opening.
select tests.set_hours(interval '-10 minutes', interval '8 hours');
select tests.act_as('staff');
insert into tests.snap select 's6', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select distinct s from tests.snap where name = 's6'), 'open_all', 'just opened with a closed line: open_all');
select is((select r from tests.snap where name = 's6' and q = tests.id('queue_o2')), null, 'the open line accepts');

-- Open since the morning, a line closed: that was a choice, so nothing is asked.
select tests.set_hours(interval '-4 hours', interval '8 hours');
select tests.act_as('staff');
insert into tests.snap select 's6b', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select distinct s from tests.snap where name = 's6b'), null, 'later in the day a closed line prompts nothing');

-- Paused is its own reason.
update app.queues set manual_state = 'paused' where id = tests.id('queue_o2');
select tests.act_as('staff');
insert into tests.snap select 's7', queue_id, manual_state, accepting, not_accepting_reason, open_now, suggestion
  from api.get_location_open_state(tests.id('loc_a'));
select tests.as_postgres();
select is((select r from tests.snap where name = 's7' and q = tests.id('queue_o2')), 'paused', 'paused reports paused');

-- Cross tenant and role: other org's owner and anon see nothing.
select tests.act_as('other_owner');
select throws_ok($$ select * from api.get_location_open_state(tests.id('loc_a')) $$, 'not_found',
  'cross-tenant: another org''s owner gets not_found');
select tests.as_anon();
select throws_ok($$ select * from api.get_location_open_state(tests.id('loc_a')) $$, '42501', null,
  'anon cannot execute it');
select tests.as_postgres();
select throws_ok($$ select * from api.get_location_open_state(gen_random_uuid()) $$, null, 'not_found',
  'an unknown location is not_found');

select * from finish();
rollback;
