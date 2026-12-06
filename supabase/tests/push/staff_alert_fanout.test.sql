-- Lane P, P2: staff alerts for a guest joining, arriving and writing; who gets them; the abuse bound.
begin;
\ir ../helpers/_setup.psql
select plan(26);
select tests.create_world();
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
delete from app.staff_push_devices;
delete from app.staff_alert_prefs;
delete from app.notifications where dedupe_key <> 'fixture-a';

insert into app.locations (id, org_id, name, slug, tz)
values (tests.new_id('loc_a2'), tests.id('org_a'), 'Location A2', 'test-location-a2', 'America/New_York');
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values
  (tests.new_id('queue_p'), tests.id('org_a'), tests.id('loc_a'), 'Push', 'P');

insert into app.staff_push_devices (id, org_id, user_id, location_id, platform, token, endpoint, p256dh, auth) values
  (tests.new_id('d_staff'), tests.id('org_a'), tests.id('staff'), null, 'web', null, 'https://fcm.googleapis.com/fcm/send/a1', repeat('A', 87), repeat('B', 22)),
  (tests.new_id('d_manager'), tests.id('org_a'), tests.id('manager'), tests.id('loc_a'), 'web', null, 'https://fcm.googleapis.com/fcm/send/b2', repeat('A', 87), repeat('B', 22)),
  (tests.new_id('d_manager_other'), tests.id('org_a'), tests.id('manager'), tests.id('loc_a2'), 'web', null, 'https://fcm.googleapis.com/fcm/send/b3', repeat('A', 87), repeat('B', 22)),
  (tests.new_id('d_admin'), tests.id('org_a'), tests.id('admin'), null, 'web', null, 'https://fcm.googleapis.com/fcm/send/c3', repeat('A', 87), repeat('B', 22)),
  (tests.new_id('d_owner'), tests.id('org_a'), tests.id('owner'), null, 'web', null, 'https://fcm.googleapis.com/fcm/send/d4', repeat('A', 87), repeat('B', 22)),
  (tests.new_id('d_other_org'), tests.id('org_b'), tests.id('other_owner'), null, 'web', null, 'https://fcm.googleapis.com/fcm/send/e5', repeat('A', 87), repeat('B', 22));
update app.staff_push_devices set disabled_at = now() where id = tests.id('d_owner');

create view tests.alerts as
  select n.*, (select t.name from tests.ids t where t.id = n.recipient_ref) as device
  from app.notifications n where n.template_key like 'staff\_%';
grant select on tests.alerts to public;

-- A guest joins (the fixture's admin has a live operator session: it is a shared tablet account).
select tests.new_visit('g1', 'queue_p');
select results_eq($$ select device, channel::text, template_key from tests.alerts order by device $$,
  $$ values ('d_manager', 'push', 'staff_joined'), ('d_staff', 'push', 'staff_joined') $$,
  'a join alerts each eligible device: every browser by push');
select is((select visit_id from tests.alerts limit 1), null, 'the row names no visit');
select is((select vars from tests.alerts where device = 'd_staff'),
  jsonb_build_object('location_id', tests.id('loc_a'), 'location_name', 'Location A',
    'waiting', (select count(*) from app.visits where location_id = tests.id('loc_a') and status = 'waiting' and id <> tests.id('g1') ) + 1,
    'badge', (select count(*) from app.visits where location_id = tests.id('loc_a') and status = 'waiting' and id <> tests.id('g1')) + 1),
  'it carries the location, its name and the waiting count, nothing about the guest');
select is((select count(*)::int from tests.alerts where device in ('d_other_org')), 0, 'org B''s device is not alerted');
select is((select count(*)::int from tests.alerts where device in ('d_manager_other', 'd_owner', 'd_admin')), 0,
  'another location, a disabled device and a shared tablet account are not alerted');

-- The abuse bound: 100 more joins inside the window add nothing.
select tests.new_visit('b' || i, 'queue_p') from generate_series(1, 100) i;
select is((select count(*)::int from tests.alerts), 2, '100 joins in a minute add no alerts within the 30 s window');
update app.notifications set created_at = now() - interval '31 seconds' where template_key like 'staff\_%';
select tests.new_visit('g2', 'queue_p');
select is((select count(*)::int from tests.alerts), 4, 'after 30 seconds the next join alerts again, once per device');
select is((select count(*)::int from tests.alerts where created_at = now()), 2, '... so a minute holds at most one new alert per device');
select is((select (vars ->> 'badge')::int from tests.alerts where vars ->> 'waiting' = (select count(*)::text from app.visits where location_id = tests.id('loc_a') and status = 'waiting') limit 1),
  (select count(*)::int from app.visits where location_id = tests.id('loc_a') and status = 'waiting'), 'the badge is the waiting count');

-- Exclusions, one at a time. Each test resets the window first.
create function tests.clear_alerts() returns void language sql as $$ delete from app.notifications where template_key like 'staff\_%' $$;
select tests.clear_alerts();
insert into app.staff_alert_prefs (org_id, user_id, types, scope) values
  (tests.id('org_a'), tests.id('staff'), '{arrived}', 'assigned_or_unassigned');
select tests.new_visit('g3', 'queue_p');
select is((select count(*)::int from tests.alerts where device = 'd_staff'), 0, 'a member who turned joined alerts off gets none');
select is((select count(*)::int from tests.alerts where device = 'd_manager'), 1, 'others still do');

select tests.clear_alerts();
update app.staff_alert_prefs set types = '{joined}' where user_id = tests.id('staff');
update app.visits set assigned_staff_id = tests.id('manager') where id = tests.id('g3');
select private.enqueue_staff_alert('joined', tests.id('org_a'), tests.id('loc_a'), tests.id('queue_p'), tests.id('manager'), null);
select is((select array_agg(device order by device) from tests.alerts where device in ('d_staff', 'd_manager')), array['d_manager'],
  'a guest assigned to someone else alerts only them (the default scope)');
select tests.clear_alerts();
update app.staff_alert_prefs set scope = 'all' where user_id = tests.id('staff');
select private.enqueue_staff_alert('joined', tests.id('org_a'), tests.id('loc_a'), tests.id('queue_p'), tests.id('manager'), null);
select is((select count(*)::int from tests.alerts where device = 'd_staff'), 1, 'scope all alerts regardless of assignment');

select tests.clear_alerts();
insert into app.staff_presence (org_id, location_id, user_id, status) values (tests.id('org_a'), tests.id('loc_a'), tests.id('manager'), 'break')
  on conflict (user_id, location_id) do update set status = 'break', updated_at = now();
select private.enqueue_staff_alert('joined', tests.id('org_a'), tests.id('loc_a'), tests.id('queue_p'), null, null);
select is((select count(*)::int from tests.alerts where device = 'd_manager'), 0, 'a member on break gets none');
update app.staff_presence set updated_at = now() - interval '13 hours' where user_id = tests.id('manager');
select tests.clear_alerts();
select private.enqueue_staff_alert('joined', tests.id('org_a'), tests.id('loc_a'), tests.id('queue_p'), null, null);
select is((select count(*)::int from tests.alerts where device = 'd_manager'), 1, 'break reported over 12 hours ago does not count');

select tests.clear_alerts();
update app.queues set use_shift_schedule = true where id = tests.id('queue_p');
insert into app.staff_shifts (org_id, location_id, user_id, during)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('manager'), tstzrange(now() - interval '1 hour', now() + interval '1 hour'));
select private.enqueue_staff_alert('joined', tests.id('org_a'), tests.id('loc_a'), tests.id('queue_p'), null, null);
select is((select array_agg(device order by device) from tests.alerts), array['d_manager'], 'on a rostered queue only members on shift now are alerted');
update app.queues set use_shift_schedule = false where id = tests.id('queue_p');

-- Arrival and replies.
select tests.clear_alerts();
select private.set_actor('guest', null);
insert into app.visit_events (org_id, visit_id, type, from_status, to_status, actor_kind)
values (tests.id('org_a'), tests.id('g3'), 'check_in', 'waiting', 'waiting', 'guest');
select is((select count(*)::int from tests.alerts where template_key = 'staff_arrived'), 1, 'a guest arriving for a booking alerts (the staff member prefers joined only, manager gets it)');
select tests.clear_alerts();
select private.set_actor('staff', tests.id('staff'));
insert into app.visit_events (org_id, visit_id, type, from_status, to_status, actor_kind, actor_id)
values (tests.id('org_a'), tests.id('g3'), 'check_in', 'waiting', 'waiting', 'staff', tests.id('staff'));
select is((select count(*)::int from tests.alerts), 0, 'staff checking a guest in alerts nobody');
delete from app.staff_alert_prefs;
select tests.clear_alerts();
insert into app.visit_messages (org_id, location_id, visit_id, sender, body)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('g3'), 'guest', 'I am outside');
select is((select array_agg(device) from tests.alerts where template_key = 'staff_replied'), array['d_manager'], 'a guest message alerts as staff_replied, to the member the guest is assigned to');
select tests.clear_alerts();
insert into app.visit_messages (org_id, location_id, visit_id, sender, staff_user_id, body)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('g3'), 'staff', tests.id('staff'), 'Coming');
select is((select count(*)::int from tests.alerts), 0, 'a staff message alerts nobody');

-- A member limited to other locations, and a join in another org.
select tests.clear_alerts();
update app.memberships set location_ids = array[tests.id('loc_a2')] where org_id = tests.id('org_a') and user_id = tests.id('manager');
select private.enqueue_staff_alert('joined', tests.id('org_a'), tests.id('loc_a'), tests.id('queue_p'), null, null);
select is((select count(*)::int from tests.alerts where device = 'd_manager'), 0, 'a member limited to other locations gets none');
select tests.clear_alerts();
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values (tests.new_id('queue_pb'), tests.id('org_b'), tests.id('loc_b'), 'Push B', 'B');
select tests.new_visit('gb', 'queue_pb');
select is((select array_agg(device) from tests.alerts), array['d_other_org'], 'a join in org B alerts only org B''s devices');

-- The dispatcher gets the keys and no consent hurdle.
select tests.new_visit('g9', 'queue_p');
update app.notifications set next_attempt_at = now() - interval '1 minute';
select tests.as_service();
create temp table claimed as select * from api.claim_outbox(50, 60);
grant select on claimed to postgres;
select tests.as_postgres();
select is((select recipient from claimed where channel = 'push' limit 1) ->> 'kind', 'push', 'claim_outbox addresses a browser by its endpoint');
select ok(exists (select 1 from claimed c where c.channel = 'push' and c.recipient ->> 'endpoint' = 'https://fcm.googleapis.com/fcm/send/a1'), '... the right one');
select is((select array_agg(distinct recipient ->> 'endpoint') from claimed where channel = 'push' and template_key like 'staff\_%'), array['https://fcm.googleapis.com/fcm/send/a1', 'https://fcm.googleapis.com/fcm/send/e5'], 'and browsers by their endpoint');
select is((select bool_and(has_consent and not is_suppressed and body is not null and subject = '{location_name}') from claimed where template_key like 'staff\_%'), true,
  'a device is its own opt-in, and the generic text and title template are there');

select * from finish();
rollback;
