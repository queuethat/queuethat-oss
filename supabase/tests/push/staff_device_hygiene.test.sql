-- Lane P, P5: alerts stop reaching a person who handed the phone over, left the org, or whose
-- tablet account went under an operator.
begin;
\ir ../helpers/_setup.psql
select plan(6);
select tests.create_world();
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
delete from app.staff_push_devices;
delete from app.notifications where dedupe_key <> 'fixture-a';
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values (tests.new_id('queue_h'), tests.id('org_a'), tests.id('loc_a'), 'H', 'H');
create view tests.alerts as
  select n.*, d.user_id as device_user from app.notifications n join app.staff_push_devices d on d.id = n.recipient_ref
  where n.template_key like 'staff\_%';
grant select on tests.alerts to public;

-- One browser, signed in as the manager.
select tests.act_as('manager');
select api.register_staff_device(tests.id('org_a'), 'web', null, 'https://fcm.googleapis.com/fcm/send/9f', repeat('A', 87), repeat('B', 22));
select tests.as_postgres();
select tests.new_visit('h1', 'queue_h');
select is((select array_agg(device_user) from tests.alerts), array[tests.id('manager')], 'alerts go to the signed-in member');

-- The browser is handed to the staff member, who signs in and registers it: the manager hears nothing more.
delete from app.notifications where template_key like 'staff\_%';
select tests.act_as('staff');
select api.register_staff_device(tests.id('org_a'), 'web', null, 'https://fcm.googleapis.com/fcm/send/9f', repeat('A', 87), repeat('B', 22));
select tests.as_postgres();
select tests.new_visit('h2', 'queue_h');
select is((select array_agg(device_user) from tests.alerts), array[tests.id('staff')], 'after the handover alerts go to the new member only');
select is((select count(*)::int from app.staff_push_devices), 1, 'the browser is still one row');

-- Signing out unregisters it.
select tests.act_as('staff');
select api.unregister_staff_device('web', 'https://fcm.googleapis.com/fcm/send/9f');
select tests.as_postgres();
delete from app.notifications where template_key like 'staff\_%';
select tests.new_visit('h3', 'queue_h');
select is((select count(*)::int from tests.alerts), 0, 'after unregistering nobody is alerted');

-- Leaving the org removes the member's devices and choices with them.
select tests.act_as('manager');
select api.register_staff_device(tests.id('org_a'), 'web', null, 'https://fcm.googleapis.com/fcm/send/8e', repeat('A', 87), repeat('B', 22));
select api.set_staff_alert_prefs(tests.id('org_a'), array['joined'], 'all');
select tests.as_postgres();
delete from app.memberships where org_id = tests.id('org_a') and user_id = tests.id('manager');
select is((select count(*)::int from app.staff_push_devices where user_id = tests.id('manager')), 0, 'removing the member removes their devices');
select is((select count(*)::int from app.staff_alert_prefs where user_id = tests.id('manager')), 0, '... and their alert choices');

select * from finish();
rollback;
