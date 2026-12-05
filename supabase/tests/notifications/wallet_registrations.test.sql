-- W1 (#209): Wallet pass registrations and the service-only RPCs behind the wallet-pass function.
begin;
\ir ../helpers/_setup.psql
select plan(22);
select tests.create_world();

delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
create table tests.tokens (name text primary key, token text);
grant select on all tables in schema tests to anon, authenticated, service_role;
grant insert on tests.tokens to anon;

select tests.as_anon();
insert into tests.tokens select 'ann', (api.join_queue(tests.id('queue_a'), null, 'Ann', null, null, 1, null, gen_random_uuid())).token;
select tests.as_postgres();

create function tests.tok() returns text language sql as $$ select token from tests.tokens where name = 'ann' $$;
grant execute on all functions in schema tests to anon, authenticated, service_role;
create function tests.regs() returns bigint language sql security definer as $$
  select count(*) from app.pass_registrations where visit_id = (select id from app.visits where guest_token_hash = private.token_hash(tests.tok()))
$$;
grant execute on function tests.regs() to service_role;

-- Not callable by guests or signed-in staff, whoever they are.
select tests.as_anon();
select throws_ok($$ select api.wallet_pass_serial('x') $$, '42501', null, 'anon cannot ask for a serial');
select throws_ok($$ select api.wallet_register('x', 'device-library-9', repeat('ab', 16)) $$, '42501', null, 'anon cannot register');
select throws_ok($$ select * from app.pass_registrations $$, '42501', null, 'anon cannot read registrations');
select tests.as_user(tests.id('owner'));
select throws_ok($$ select api.wallet_updated_serials('device-library-1', null) $$, '42501', null, 'a signed-in owner cannot list serials');
select throws_ok($$ select * from app.pass_registrations $$, '42501', null, 'an owner cannot read device tokens either');

select tests.as_service();
select is((select api.wallet_pass_serial(tests.tok())) is not null, true, 'the function gets a serial for a live token');
select throws_ok($$ select api.wallet_pass_serial('not-a-token') $$, 'P0001', 'not_found', 'an unknown token is not_found');
select lives_ok($$ select api.wallet_register(tests.tok(), 'device-library-9', repeat('ab', 16)) $$, 'registers a device');
select lives_ok($$ select api.wallet_register(tests.tok(), 'device-library-9', repeat('cd', 16)) $$, 'registering again only refreshes the token');
select is(tests.regs(), 1::bigint, '... and keeps one row');
select is((select push_token from app.pass_registrations where device_library_id = 'device-library-9'), repeat('cd', 16), '... with the new push token');
select throws_ok($$ select api.wallet_register(tests.tok(), '../bad', repeat('ab', 16)) $$, 'P0001', 'invalid_input', 'a malformed device id is rejected');
select throws_ok($$ select api.wallet_register(tests.tok(), 'device-library-8', 'zz') $$, 'P0001', 'invalid_input', 'a non-hex push token is rejected');
select throws_ok($$ select api.wallet_register('nope', 'device-library-8', repeat('ab', 16)) $$, 'P0001', 'not_found', 'an unknown token cannot register');

do $$ begin
  for i in 1..6 loop perform api.wallet_register(tests.tok(), 'device-extra-' || i, repeat('ab', 16)); end loop;
end $$;
select is(tests.regs(), 5::bigint, 'a visit keeps only its five newest devices');

-- Within one transaction the five kept are arbitrary, so ask about whichever device survived.
create temp table kept as select device_library_id as d from app.pass_registrations where device_library_id like 'device-%' and visit_id <> tests.id('visit_a') limit 1;
grant select on kept to service_role;
select is((select count(*) from api.wallet_updated_serials((select d from kept), null)), 1::bigint, 'a device lists its pass');
select is((select count(*) from api.wallet_updated_serials((select d from kept), now() + interval '1 hour')), 0::bigint, '... unless nothing changed since the tag');

select api.wallet_unregister(tests.tok(), (select d from kept));
select is((select count(*) from api.wallet_updated_serials((select d from kept), null)), 0::bigint, 'unregistering removes it (and an unknown device lists nothing)');

-- The tag Wallet echoes is whole milliseconds: a list answer must not stay "newer" than its own tag.
update app.pass_registrations set pass_updated_at = timestamptz '2026-12-05 10:00:00.123456+00'
where device_library_id = 'device-library-1';
select is((select updated_at from api.wallet_updated_serials('device-library-1', null)), timestamptz '2026-12-05 10:00:00.123+00', 'updated_at is whole milliseconds');
select is((select count(*) from api.wallet_updated_serials('device-library-1', timestamptz '2026-12-05 10:00:00.123+00')), 0::bigint, '... so the tag it hands out lists nothing more');

-- Registrations of visits that ended long ago are forgotten; live ones stay.
select tests.as_postgres();
alter table app.visits disable trigger user; -- the state machine guard would refuse this shortcut
update app.visits set finished_at = now() - interval '14 hours', status = 'served'
where id = tests.id('visit_a');
alter table app.visits enable trigger user;
select is(ops.purge_pass_registrations(), 1, 'a long-finished visit''s device is purged');
select is((select count(*) from app.pass_registrations where visit_id = tests.id('visit_a')), 0::bigint, '... and gone');

select * from finish();
rollback;
