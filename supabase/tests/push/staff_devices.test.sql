-- Lane P, P1: api.register_staff_device, api.unregister_staff_device, api.set_staff_alert_prefs.
begin;
\ir ../helpers/_setup.psql
select plan(17);
select tests.create_world();

create temp table keys as select 'https://fcm.googleapis.com/fcm/send/1f' as ep1, 'https://fcm.googleapis.com/fcm/send/2e' as ep2,
  'https://fcm.googleapis.com/fcm/send/abc' as ep, repeat('A', 87) as p, repeat('B', 22) as a;
grant all on keys to public;

-- Register two browsers.
select tests.act_as('manager');
select lives_ok(format($$ select api.register_staff_device(%L, 'web', null, %L, %L, %L) $$, tests.id('org_a'), (select ep1 from keys), (select p from keys), (select a from keys)),
  'a member registers a browser');
select lives_ok(format($$ select api.register_staff_device(%L, 'web', null, %L, %L, %L, %L) $$,
  tests.id('org_a'), (select ep from keys), (select p from keys), (select a from keys), tests.id('loc_a')),
  'a member registers a browser for one location');
select lives_ok(format($$ select api.register_staff_device(%L, 'web', null, %L, %L, %L) $$, tests.id('org_a'), (select ep1 from keys), (select p from keys), (select a from keys)),
  'registering again is a no-op');
select is((select count(*)::int from app.staff_push_devices where user_id = tests.id('manager')), 2, 'two devices, not three');

-- Validation.
select throws_ok(format($$ select api.register_staff_device(%L, 'web', null, 'not a url', %L, %L) $$, tests.id('org_a'), (select p from keys), (select a from keys)), 'P0001', 'invalid_input', 'a bad endpoint is refused');
select throws_ok(format($$ select api.register_staff_device(%L, 'web', null, 'https://evil.example/x', %L, %L) $$,
  tests.id('org_a'), (select p from keys), (select a from keys)), 'P0001', 'invalid_input', 'an unknown push host is refused');
select throws_ok(format($$ select api.register_staff_device(%L, 'android', null, %L, %L, %L) $$, tests.id('org_a'), (select ep1 from keys), (select p from keys), (select a from keys)), 'P0001', 'invalid_input', 'an unknown platform is refused');

-- A handed-over browser moves to the new member, and the old one stops owning it.
select tests.act_as('staff');
select api.register_staff_device(tests.id('org_a'), 'web', null, (select ep1 from keys), (select p from keys), (select a from keys));
select is((select user_id from app.staff_push_devices where endpoint = (select ep1 from keys)), tests.id('staff'), 'the device moved to the new member');
select tests.act_as('manager');
select is((select count(*)::int from app.staff_push_devices where endpoint = (select ep1 from keys)), 0, 'the previous member no longer sees it');
select tests.as_postgres();

-- Only five devices per member.
select tests.act_as('admin');
select api.register_staff_device(tests.id('org_a'), 'web', null, 'https://fcm.googleapis.com/fcm/send/' || i, (select p from keys), (select a from keys)) from generate_series(10, 17) i;
select is((select count(*)::int from app.staff_push_devices where user_id = tests.id('admin')), 5, 'the oldest devices are dropped past five');

-- Unregister touches only the caller's own device.
select tests.act_as('manager');
select api.unregister_staff_device('web', (select ep1 from keys));
select tests.as_postgres();
select is((select count(*)::int from app.staff_push_devices where endpoint = (select ep1 from keys)), 1, 'another member cannot unregister my device');
select tests.act_as('staff');
select api.unregister_staff_device('web', (select ep1 from keys));
select tests.as_postgres();
select is((select count(*)::int from app.staff_push_devices where endpoint = (select ep1 from keys)), 0, 'the owner unregisters it');

-- Alert prefs.
select tests.act_as('manager');
select api.set_staff_alert_prefs(tests.id('org_a'), array['arrived', 'joined', 'joined'], 'all');
select is((select types from app.staff_alert_prefs where user_id = tests.id('manager')), array['arrived', 'joined'], 'types are stored once, sorted');
select throws_ok(format($$ select api.set_staff_alert_prefs(%L, array['joined', 'bogus'], 'all') $$, tests.id('org_a')), 'P0001', 'invalid_input', 'an unknown alert kind is refused');

-- A tablet under an operator token cannot register: alerts follow a person.
select tests.act_as('admin');
set local request.headers = '{"x-operator-token":"fixture-operator-token"}';
select throws_ok(format($$ select api.register_staff_device(%L, 'web', null, %L, %L, %L) $$, tests.id('org_a'), (select ep2 from keys), (select p from keys), (select a from keys)), '42501', 'permission_denied', 'an operator token cannot register a device');
set local request.headers = '{}';

-- Cross tenant: org B's owner can neither register into org A nor set its prefs.
select tests.act_as('other_owner');
select throws_ok(format($$ select api.register_staff_device(%L, 'web', null, %L, %L, %L) $$, tests.id('org_a'), (select ep2 from keys), (select p from keys), (select a from keys)), 'P0001', 'not_found', 'org B cannot register a device in org A');
select throws_ok(format($$ select api.set_staff_alert_prefs(%L, array['joined'], 'all') $$, tests.id('org_a')), 'P0001', 'not_found', 'org B cannot set prefs in org A');

select * from finish();
rollback;
