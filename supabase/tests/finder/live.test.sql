-- #141 location finder: api.get_org_live, the live status of the cards a guest is looking at.
begin;
\ir ../helpers/_setup.psql
select plan(19);
select tests.create_world();

update app.organizations set public_slug = 'acme' where id = tests.id('org_a');
update app.organizations set public_slug = 'bravo' where id = tests.id('org_b');

-- loc_a: open around the clock, one line with three guests, one bookable service.
delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
delete from app.capacity_rules where location_id = tests.id('loc_a');
delete from app.availability_rules; delete from app.availability_exceptions;
update app.queues set archived_at = now() where location_id = tests.id('loc_a');
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values
  (tests.new_id('queue_l'), tests.id('org_a'), tests.id('loc_a'), 'Live', 'L');
insert into app.services (id, org_id, location_id, name, expected_minutes) values
  (tests.new_id('svc_l'), tests.id('org_a'), tests.id('loc_a'), 'Cut', 10);
insert into app.queue_services (org_id, location_id, queue_id, service_id) values
  (tests.id('org_a'), tests.id('loc_a'), tests.id('queue_l'), tests.id('svc_l'));
select tests.new_visit('l' || n, 'queue_l') from generate_series(1, 3) n;
insert into app.booking_policies (org_id, location_id, service_id, bookable, min_notice_minutes)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('svc_l'), true, 0)
on conflict (service_id) do update set bookable = true, min_notice_minutes = 0;

-- loc_a2: closed today by an exception, no lines. loc_a3: unlisted.
insert into app.locations (id, org_id, name, slug, tz) values
  (tests.new_id('loc_a2'), tests.id('org_a'), 'Closed today', 'test-closed', 'America/New_York'),
  (tests.new_id('loc_a3'), tests.id('org_a'), 'Hidden', 'test-hidden', 'America/New_York');
insert into app.business_hours (org_id, location_id, weekday, opens, closes)
select tests.id('org_a'), tests.id('loc_a2'), d, '09:00', '17:00' from generate_series(0, 6) d;
insert into app.hours_exceptions (org_id, location_id, date, closed)
values (tests.id('org_a'), tests.id('loc_a2'), (now() at time zone 'America/New_York')::date, true);
update app.locations set listed = false where id = tests.id('loc_a3');

create table tests.live as select * from api.get_org_live('acme', array[tests.id('loc_a')]) where false;
grant all on tests.live to anon;

select tests.as_anon();
select lives_ok($$ insert into tests.live select * from api.get_org_live('acme',
  array[tests.id('loc_a'), tests.id('loc_a2'), tests.id('loc_a3'), tests.id('loc_b'), gen_random_uuid()]) $$,
  'anon reads live status');
select is((select array_agg(location_id order by location_id) from tests.live),
  (select array_agg(x order by x) from unnest(array[tests.id('loc_a'), tests.id('loc_a2')]) x),
  'only listed locations of this org come back: unlisted, unknown and cross-tenant ids are ignored');

-- Open, accepting, with a wait and a slot.
select ok((select open_now and next_change_at is null from tests.live where location_id = tests.id('loc_a')),
  'a location open around the clock is open with no next change');
select ok((select accepting and not_accepting_reason is null from tests.live where location_id = tests.id('loc_a')),
  'it accepts joins');
select is((select waiting_count from tests.live where location_id = tests.id('loc_a')), 3, 'it counts the waiting guests');
select is((select eta_state::text from tests.live where location_id = tests.id('loc_a')), 'ok', 'it has a wait estimate');
select ok((select eta_low is not null and eta_high >= eta_low from tests.live where location_id = tests.id('loc_a')),
  'with a range');
select is((select next_slot_at from tests.live where location_id = tests.id('loc_a')), null,
  'no weekly hours means no bookable slots');

-- Closed today, no lines: not open, opens later, not accepting, no slot.
select ok((select not open_now and next_change_at > now() from tests.live where location_id = tests.id('loc_a2')),
  'a location closed today reports when it next opens');
select is((select concat_ws('|', accepting, not_accepting_reason, waiting_count, eta_state, next_slot_at)
           from tests.live where location_id = tests.id('loc_a2')), 'f|closed|0',
  'a location with no lines is not accepting, with no wait and no slot');

-- Full line: the reason comes through and there is no estimate.
select tests.as_postgres();
update app.queues set capacity = 3 where id = tests.id('queue_l');
select tests.as_anon();
select is((select concat_ws('|', accepting, not_accepting_reason, eta_state)
           from api.get_org_live('acme', array[tests.id('loc_a')])), 'f|full', 'a full line says full, with no estimate');

-- With daily hours (slots come from them) the next slot is within 7 days.
select tests.as_postgres();
update app.queues set capacity = null where id = tests.id('queue_l');
insert into app.business_hours (org_id, location_id, weekday, opens, closes)
select tests.id('org_a'), tests.id('loc_a'), d, '08:00', '20:00' from generate_series(0, 6) d;
select tests.as_anon();
select ok((select next_slot_at > now() and next_slot_at < now() + interval '8 days'
           from api.get_org_live('acme', array[tests.id('loc_a')])), 'the next bookable slot is within 7 days');

select tests.as_postgres();
select is(private.location_next_slot(tests.id('loc_a'), now() - interval '1 second'), null,
  'past its time budget the slot search gives up with null');

-- No bookable services: no slot.
select tests.as_postgres();
update app.booking_policies set bookable = false where location_id = tests.id('loc_a');
select tests.as_anon();
select is((select next_slot_at from api.get_org_live('acme', array[tests.id('loc_a')])), null,
  'no bookable service means no next slot');

-- The id cap and inputs.
select throws_ok($$ select * from api.get_org_live('acme', array(select gen_random_uuid() from generate_series(1, 21))) $$,
  'P0001', 'invalid_input', 'more than 20 ids is invalid_input');
select throws_ok($$ select * from api.get_org_live('acme', null) $$, 'P0001', 'invalid_input', 'a null list is invalid_input');
select is((select count(*)::int from api.get_org_live('acme', array(select gen_random_uuid() from generate_series(1, 20)))), 0,
  '20 unknown ids are fine and return nothing');
select is((select count(*)::int from api.get_org_live('bravo', array[tests.id('loc_a')])), 0,
  'cross-tenant: org B''s finder never reports org A''s location');
select throws_ok($$ select * from api.get_org_live('no-such-org', array[tests.id('loc_a')]) $$, 'P0001', 'not_found',
  'an unknown org is not_found');

select * from finish();
rollback;
