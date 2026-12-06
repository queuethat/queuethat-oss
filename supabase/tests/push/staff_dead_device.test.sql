-- Lane P, P3: a push service's "gone" answer deactivates the staff device; other failures do not.
begin;
\ir ../helpers/_setup.psql
select plan(5);
select tests.create_world();
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
delete from app.staff_push_devices;
delete from app.notifications where dedupe_key <> 'fixture-a';
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values (tests.new_id('queue_x'), tests.id('org_a'), tests.id('loc_a'), 'X', 'X');
insert into app.staff_push_devices (id, org_id, user_id, platform, endpoint, p256dh, auth) values
  (tests.new_id('d_gone'), tests.id('org_a'), tests.id('staff'), 'web', 'https://fcm.googleapis.com/fcm/send/a1', repeat('A', 87), repeat('B', 22)),
  (tests.new_id('d_refused'), tests.id('org_a'), tests.id('manager'), 'web', 'https://fcm.googleapis.com/fcm/send/b2', repeat('A', 87), repeat('B', 22));
select tests.new_visit('x1', 'queue_x');
select is((select count(*)::int from app.notifications where template_key = 'staff_joined'), 2, 'a join queued an alert per device');

update app.notifications set next_attempt_at = now() - interval '1 minute';
select tests.as_service();
create temp table claimed as select * from api.claim_outbox(50, 60);
grant select on claimed to postgres;
select api.report_outbox_result((select id from claimed where recipient ->> 'endpoint' = 'https://fcm.googleapis.com/fcm/send/a1'), '{"status": "gone", "error_code": "gone", "provider": "webpush"}');
select api.report_outbox_result((select id from claimed where recipient ->> 'endpoint' = 'https://fcm.googleapis.com/fcm/send/b2'), '{"status": "failed", "retryable": false, "error_code": "bad_vapid_key", "provider": "webpush"}');
select tests.as_postgres();
select isnt((select disabled_at from app.staff_push_devices where id = tests.id('d_gone')), null, 'a dead token deactivates the device');
select is((select disabled_at from app.staff_push_devices where id = tests.id('d_refused')), null, 'a refused provider key does not');

-- The next join skips the disabled device.
update app.notifications set created_at = now() - interval '2 minutes';
select tests.new_visit('x2', 'queue_x');
select is((select count(*)::int from app.notifications where template_key = 'staff_joined' and recipient_ref = tests.id('d_gone') and created_at = now()), 0, 'a disabled device gets no more alerts');

-- Registering it again turns it back on.
select tests.act_as('staff');
select api.register_staff_device(tests.id('org_a'), 'web', null, 'https://fcm.googleapis.com/fcm/send/a1', repeat('A', 87), repeat('B', 22));
select tests.as_postgres();
select is((select disabled_at from app.staff_push_devices where id = tests.id('d_gone')), null, 'registering the device again reactivates it');

select * from finish();
rollback;
