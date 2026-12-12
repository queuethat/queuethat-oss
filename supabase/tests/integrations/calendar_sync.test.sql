-- #282 (ADR 0014) stage 2: calendar connections, tokens in Vault, write-back rows, push and reauth.
begin;
\ir ../helpers/_setup.psql
select plan(50);
select tests.create_world();
update app.payment_policies set mode = 'none';
delete from app.calendar_connections; -- the world's fixture connection

-- Ada is a provider at loc_a with her own line; next week's Monday 09:00 is bookable.
delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.availability_rules;
insert into app.business_hours (org_id, location_id, weekday, opens, closes)
values (tests.id('org_a'), tests.id('loc_a'), 1, '09:00', '12:00');
select tests.create_user('ada');
insert into app.memberships (org_id, user_id, role, location_ids) values (tests.id('org_a'), tests.id('ada'), 'staff', null);
insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind, provider_user_id)
values (tests.new_id('line_ada'), tests.id('org_a'), tests.id('loc_a'), 'Dr Ada', 'D', 'provider', tests.id('ada'));
insert into app.services (id, org_id, location_id, name, expected_minutes)
values (tests.new_id('svc_ada'), tests.id('org_a'), tests.id('loc_a'), 'Checkup', 30);
insert into app.queue_services (org_id, location_id, queue_id, service_id)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('line_ada'), tests.id('svc_ada'));
insert into app.booking_policies (org_id, service_id, bookable, slot_minutes, slot_offset_minutes, min_notice_minutes)
values (tests.id('org_a'), tests.id('svc_ada'), true, 30, 0, 60);
create temp table ctx as
select (select slug from app.locations where id = tests.id('loc_a')) as slug,
       ((current_date + 7 + ((1 - extract(dow from current_date)::int + 7) % 7) + time '09:00')
         at time zone (select tz from app.locations where id = tests.id('loc_a'))) as slot;
grant select on ctx to public;
create function tests.slot_open() returns boolean language sql security definer as $$
  select exists (select 1 from private.slot_candidates(tests.id('svc_ada'), ((select slot from ctx) at time zone 'UTC')::date - 1,
                                        ((select slot from ctx) at time zone 'UTC')::date + 1) c where c.slot_start = (select slot from ctx))
$$;
grant execute on function tests.slot_open() to public;
create temp table st (k text primary key, v text);
grant all on st to public;

-- Connecting
select tests.as_user(tests.id('other_owner'));
select throws_ok(format($$ select api.begin_calendar_connect(%L, 'google') $$, tests.id('org_a')), 'P0001', 'not_found',
  'cross-tenant: a non-member cannot start a connection in another org');
select tests.as_postgres();
insert into app.org_entitlements (org_id, key, value, reason) values (tests.id('org_a'), 'feature.integrations', 'false', 'test');
select tests.as_user(tests.id('ada'));
select throws_ok(format($$ select api.begin_calendar_connect(%L, 'google') $$, tests.id('org_a')), 'P0001', 'feature_not_in_plan',
  'an org whose plan lacks integrations cannot connect a calendar');
select tests.as_postgres();
delete from app.org_entitlements where org_id = tests.id('org_a') and key = 'feature.integrations';
select tests.as_user(tests.id('ada'));
insert into st select 'state', api.begin_calendar_connect(tests.id('org_a'), 'google');
select tests.as_service();
select throws_ok(format($$ select api.finish_calendar_connect(%L, %L, 'rt-1') $$, (select v from st where k = 'state'), tests.id('staff')),
  'P0001', 'not_found', 'a state is refused for any user but the one who started it');
select tests.as_postgres();
insert into st select 'state', api.begin_calendar_connect(tests.id('org_a'), 'google')
  from (select tests.as_user(tests.id('ada'))) x on conflict (k) do update set v = excluded.v;
select tests.as_service();
insert into st select 'conn', api.finish_calendar_connect((select v from st where k = 'state'), tests.id('ada'), 'rt-secret-1');
select throws_ok(format($$ select api.finish_calendar_connect(%L, %L, 'rt-2') $$, (select v from st where k = 'state'), tests.id('ada')),
  'P0001', 'not_found', 'a state works once');
select tests.as_postgres();
select is((select d.decrypted_secret from app.calendar_connections c join vault.decrypted_secrets d on d.id = c.refresh_secret_id
           where c.id = (select v from st where k = 'conn')::uuid), 'rt-secret-1', 'the refresh token is a Vault secret');
select is((select count(*)::int from app.calendar_connections c where c.id = (select v from st where k = 'conn')::uuid
           and c.status = 'active' and c.busy_calendar_ids = '{primary}' and c.write_events), 1,
  'a new connection is active, reads the main calendar and writes bookings');

-- Reading
select tests.as_user(tests.id('ada'));
select is((select count(*)::int from app.calendar_connections), 1, 'the member sees their own connection');
select throws_ok($$ select refresh_secret_id from app.calendar_connections $$, '42501', null, 'the Vault secret id is not readable');
select tests.as_user(tests.id('owner'));
select is((select count(*)::int from app.calendar_connections), 0, 'even the org owner does not see a member''s connection');
select tests.as_user(tests.id('other_owner'));
select is((select count(*)::int from app.calendar_connections), 0, 'cross-tenant: another org sees nothing');
select lives_ok(format($$ select api.disconnect_calendar(%L) $$, (select v from st where k = 'conn')), 'cross-tenant disconnect is a no-op');
select throws_ok(format($$ select api.update_calendar_connection(%L, null, false) $$, (select v from st where k = 'conn')),
  'P0001', 'not_found', 'cross-tenant: another org cannot change the connection');
select tests.as_service();
select is(api.calendar_credentials((select v from st where k = 'conn')::uuid, tests.id('staff')), null,
  'credentials are only handed out for the member''s own connection');
select is(api.calendar_credentials((select v from st where k = 'conn')::uuid, tests.id('ada')) ->> 'refresh_token', 'rt-secret-1',
  'credentials of the member''s own connection');
select tests.as_postgres();
select is((select count(*)::int from app.calendar_connections), 1, 'the connection survives the foreign disconnect');

-- Busy time in (AC1) and reauth (AC5)
update app.calendar_connections set sync_due_at = now() - interval '1 minute';
select tests.as_service();
create temp table claim as select api.claim_calendar_work(10, 60) as w;
select is((select jsonb_array_length(w -> 'syncs') from claim), 1, 'a due connection is claimed for a sync');
select is((select w -> 'syncs' -> 0 ->> 'refresh_token' from claim), 'rt-secret-1', 'with its token, for the worker only');
select is((select jsonb_array_length(api.claim_calendar_work(10, 60) -> 'syncs')), 0, 'a leased connection is not claimed twice');
select ok(tests.slot_open(), 'before the sync the slot is open');
select api.report_calendar_sync((select v from st where k = 'conn')::uuid, jsonb_build_object('status', 'ok', 'lease', gen_random_uuid(),
  'refresh_token', 'stolen', 'busy', jsonb_build_array(jsonb_build_array((select slot from ctx) - interval '10 minutes', (select slot from ctx) + interval '20 minutes'))));
select ok(tests.slot_open(), 'a report under someone else''s lease changes nothing');
select api.report_calendar_sync((select v from st where k = 'conn')::uuid, jsonb_build_object('status', 'ok', 'lease', (select w -> 'syncs' -> 0 ->> 'lease' from claim),
  'busy', jsonb_build_array(jsonb_build_array((select slot from ctx) - interval '10 minutes', (select slot from ctx) + interval '20 minutes'))));
select ok(not tests.slot_open(), 'AC1: a busy event from the calendar removes the overlapping slot');
select tests.as_postgres();
select is((select count(*)::int from app.staff_busy where source_id = (select v from st where k = 'conn')::uuid), 1,
  'busy time is stored as one range, start and end only');

-- Push (AC1): a matching channel token makes the connection due now
select tests.as_service();
select api.save_calendar_watch((select v from st where k = 'conn')::uuid, 'primary', 'chan-1', 'res-1', repeat('t', 40), now() + interval '7 days');
select is(api.calendar_push('chan-1', 'wrong'), false, 'a push with a wrong token is ignored');
select is(api.calendar_push('nope', repeat('t', 40)), false, 'a push for an unknown channel is ignored');
select tests.as_postgres();
update app.calendar_connections set sync_due_at = now() + interval '1 hour';
select tests.as_service();
select is(api.calendar_push('chan-1', repeat('t', 40)), true, 'a push with the channel token is accepted');
select tests.as_postgres();
select ok((select sync_due_at <= now() from app.calendar_connections), 'AC1: the push makes the connection sync now');
select is((select count(*)::int from app.calendar_watches where token_hash = extensions.digest(repeat('t', 40), 'sha256')), 1,
  'the channel token is kept only as sha256');

-- Write-back (AC2, AC3)
select tests.as_postgres();
insert into app.appointments (id, org_id, location_id, service_id, queue_id, staff_user_id, starts_at, ends_at, local_date, guest_name,
                              guest_phone_e164, source, idempotency_key)
values (tests.new_id('appt'), tests.id('org_a'), tests.id('loc_a'), tests.id('svc_ada'), tests.id('line_ada'), tests.id('ada'),
        (select slot from ctx) + interval '2 hours', (select slot from ctx) + interval '150 minutes', ((select slot from ctx))::date,
        E'Ann\tMarie Smith', '+15551230009', 'staff', gen_random_uuid());
select is((select status from app.calendar_events where appointment_id = tests.id('appt')), 'pending', 'AC2: a new booking queues a write');
select tests.as_service();
delete from claim;
insert into claim select api.claim_calendar_work(10, 60);
-- the push made the connection due, so this claim also leased its sync
insert into st select 'sync_lease', w -> 'syncs' -> 0 ->> 'lease' from claim;
select is((select w -> 'events' -> 0 -> 'event' ->> 'title' from claim), 'Ann · Checkup', 'AC3: the event holds the first name and service only');
select is((select (w -> 'events' -> 0 -> 'event') - 'title' - 'starts_at' - 'ends_at' from claim), '{}'::jsonb,
  'AC3: nothing but title and times is handed to the worker');
select ok((select w::text not like '%5551230009%' from claim), 'AC3: no guest contact data leaves the database');
select api.report_calendar_event((select (w -> 'events' -> 0 ->> 'id')::uuid from claim),
  jsonb_build_object('status', 'ok', 'external_id', 'ev-1', 'lease', (select w -> 'events' -> 0 ->> 'lease' from claim)));
select tests.as_postgres();
select is((select status || ':' || external_id from app.calendar_events where appointment_id = tests.id('appt')), 'synced:ev-1',
  'the calendar''s event id is kept');
update app.appointments set status = 'cancelled' where id = tests.id('appt');
select tests.as_service();
delete from claim;
insert into claim select api.claim_calendar_work(10, 60);
select is((select (w -> 'events' -> 0 ->> 'event') is null and w -> 'events' -> 0 ->> 'external_id' = 'ev-1' from claim), true,
  'AC2: cancelling asks the worker to delete the event');
select tests.as_postgres();
update app.appointments set guest_name = 'Annie' where id = tests.id('appt');
select tests.as_service();
select api.report_calendar_event((select (w -> 'events' -> 0 ->> 'id')::uuid from claim),
  jsonb_build_object('status', 'ok', 'external_id', null, 'lease', (select w -> 'events' -> 0 ->> 'lease' from claim)));
select tests.as_postgres();
select is((select status || ':' || external_id from app.calendar_events where appointment_id = tests.id('appt')), 'pending:ev-1',
  'a booking change while the worker ran voids its report: the row stays pending with the event id');
select tests.as_service();

-- Reauth (AC5)
select api.report_calendar_sync((select v from st where k = 'conn')::uuid,
  jsonb_build_object('status', 'reauth', 'error', 'invalid_grant', 'lease', (select v from st where k = 'sync_lease')));
select ok(tests.slot_open(), 'AC5: after a refresh failure booking falls back to QueueThat availability');
select tests.as_user(tests.id('ada'));
select is((select status || ':' || error_code from app.calendar_connections), 'reauth_required:invalid_grant',
  'AC5: the member sees that the calendar needs reconnecting');
select tests.as_service();
select is((select jsonb_array_length(api.claim_calendar_work(10, 60) -> 'syncs')), 0, 'a connection needing reauth is not synced');

-- Title rules
select tests.as_postgres();
select is(private.calendar_event_title(E'  <b>Zoë\u0007 O''Neil', 'Cut & colour'), 'bZoë · Cut & colour',
  'control characters and angle brackets are dropped, first name only');
select is(private.calendar_event_title(E'\u202eAnn\u200b Lee', 'Cut'), 'Ann · Cut', 'invisible and direction-changing characters are dropped');
select is(private.calendar_event_title('ann@example.com', 'Cut'), 'Cut', 'a first word that is an email address is left out');
select is(private.calendar_event_title('5551234567', 'Cut'), 'Cut', 'a first word that is a phone number is left out');

-- Plan and org checks happen at every claim, not only at connect
select tests.as_postgres();
update app.calendar_connections set status = 'active', sync_due_at = now() - interval '1 minute', locked_until = null;
insert into app.org_entitlements (org_id, key, value, reason) values (tests.id('org_a'), 'feature.integrations', 'false', 'test');
select tests.as_service();
select is((select jsonb_array_length(w -> 'syncs') + jsonb_array_length(w -> 'events') from (select api.claim_calendar_work(10, 60) w) x), 0,
  'an org whose plan lost integrations is neither synced nor written to');
select tests.as_postgres();
delete from app.org_entitlements where org_id = tests.id('org_a') and key = 'feature.integrations';

-- Choosing calendars drops the push channels of the ones left out
select tests.as_user(tests.id('ada'));
select api.update_calendar_connection((select v from st where k = 'conn')::uuid, array['work@group.test'], null);
select tests.as_postgres();
select is((select count(*)::int from app.calendar_watches), 0, 'a deselected calendar''s push channel is dropped');

-- Revoking is skipped when the member has the same provider connected in another org
select tests.as_service();
select is(api.calendar_credentials((select v from st where k = 'conn')::uuid, tests.id('ada')) ->> 'shared', 'false', 'not shared yet');
select tests.as_postgres();
insert into app.memberships (org_id, user_id, role) values (tests.id('org_b'), tests.id('ada'), 'staff');
insert into app.calendar_connections (org_id, user_id, provider) values (tests.id('org_b'), tests.id('ada'), 'google');
select tests.as_service();
select is(api.calendar_credentials((select v from st where k = 'conn')::uuid, tests.id('ada')) ->> 'shared', 'true',
  'shared with another org: the grant must not be revoked');

-- Disconnect (AC4)
select tests.as_user(tests.id('ada'));
select api.disconnect_calendar((select v from st where k = 'conn')::uuid);
select tests.as_postgres();
select is((select count(*)::int from vault.secrets where name = 'calendar:' || (select v from st where k = 'conn')), 0,
  'AC4: disconnect deletes the token from Vault');
select is((select count(*)::int from app.calendar_events) + (select count(*)::int from app.calendar_watches)
          + (select count(*)::int from app.staff_busy where source_id = (select v from st where k = 'conn')::uuid), 0,
  'AC4: and its write-back rows, push channels and busy time, so sync stops');
insert into app.appointments (org_id, location_id, service_id, queue_id, staff_user_id, starts_at, ends_at, local_date, guest_name, source, idempotency_key)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('svc_ada'), tests.id('line_ada'), tests.id('ada'), (select slot from ctx) + interval '1 hour',
        (select slot from ctx) + interval '90 minutes', ((select slot from ctx))::date, 'Bea', 'staff', gen_random_uuid());
select is((select count(*)::int from app.calendar_events), 0, 'AC4: no write is queued after disconnecting');

-- The org purge deletes rows with triggers off; the hourly sweep removes the tokens left behind
select vault.create_secret('orphan', 'calendar:' || gen_random_uuid());
select ok(ops.sweep_calendar_secrets() >= 1, 'the sweep deletes a calendar token no connection points to');
select is((select count(*)::int from vault.secrets where name like 'calendar:%'), 0, 'no calendar token is left without a connection');

select * from finish();
rollback;
