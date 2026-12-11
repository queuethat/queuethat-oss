-- #279: returning guests at the desk (api.guest_recall, api.link_visit_guest).
begin;
\ir ../helpers/_setup.psql
select plan(31);
select tests.create_world();

-- Gina (guest_a, +14155550123) was served twice before on a provider line, once with a service.
insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind)
  values (tests.new_id('sam_line'), tests.id('org_a'), tests.id('loc_a'), 'Sam', 'S', 'provider');
select tests.new_visit('old1', 'queue_a', 'Gina');
select tests.new_visit('old2', 'sam_line', 'Gina');
select tests.new_visit('cancelled', 'queue_a', 'Gina');
select tests.new_visit('today', 'queue_a', 'Gina');
select tests.new_visit('typed', 'queue_a', 'G');
select tests.new_visit('typed_email', 'queue_a', 'G');
select tests.new_visit('stranger', 'queue_a', 'Nobody');
select tests.new_visit('mixed', 'queue_a', 'M');
select tests.new_visit('finished', 'queue_a', 'F');
select private.set_actor('system', null);
update app.visits set guest_id = tests.id('guest_a'), joined_at = now() - interval '20 days' where id = tests.id('old1');
update app.visits set guest_id = tests.id('guest_a'), joined_at = now() - interval '5 days' where id = tests.id('old2');
update app.visits set guest_id = tests.id('guest_a'), joined_at = now() - interval '1 day' where id = tests.id('cancelled');
select private.set_actor('system', null, 'call');
update app.visits set status = 'called', called_at = now() where id in (tests.id('old1'), tests.id('old2'));
select private.set_actor('system', null, 'start');
update app.visits set status = 'serving', serving_at = now() where id in (tests.id('old1'), tests.id('old2'));
select private.set_actor('system', null, 'complete');
update app.visits set status = 'served', finished_at = now() where id in (tests.id('old1'), tests.id('old2'));
select private.set_actor('system', null, 'cancel');
update app.visits set status = 'cancelled', finished_at = now() where id = tests.id('cancelled');
select private.set_actor('system', null);
update app.visits set guest_id = tests.id('guest_a') where id = tests.id('today');
-- Online joins keep what the guest typed on the visit only.
update app.visits set guest_phone_e164 = '+14155550123' where id = tests.id('typed');
update app.visits set guest_email = 'gina@example.test' where id = tests.id('typed_email');
update app.visits set guest_phone_e164 = '+14155550777' where id = tests.id('stranger');
-- A regular's email next to a phone nobody has: not offered.
update app.visits set guest_email = 'gina@example.test', guest_phone_e164 = '+14155550888' where id = tests.id('mixed');
update app.visits set guest_phone_e164 = '+14155550123' where id = tests.id('finished');
select private.set_actor('system', null, 'cancel');
update app.visits set status = 'cancelled', finished_at = now() where id = tests.id('finished');
select private.set_actor('system', null);
insert into app.guest_contacts (org_id, guest_id, channel, value, created_source)
  values (tests.id('org_a'), tests.id('guest_a'), 'email', 'gina@example.test', 'staff');
insert into app.guest_notes (org_id, guest_id, author_user_id, body, created_at)
  select tests.id('org_a'), tests.id('guest_a'), tests.id('staff'), 'Note ' || n, now() + n * interval '1 minute'
  from generate_series(1, 4) n;

select tests.act_as('staff');
select is((select match from api.guest_recall(tests.id('today'))), 'linked', 'AC1: a linked visit is linked');
select is((select name from api.guest_recall(tests.id('today'))), 'Gina', 'the guest''s name');
select is((select past_visits from api.guest_recall(tests.id('today'))), 2,
  'AC2: served visits before this one count; cancelled and this one do not');
select ok((select last_visit_at from api.guest_recall(tests.id('today'))) between now() - interval '6 days' and now() - interval '4 days',
  'AC2: the last served visit''s date');
select is((select last_provider from api.guest_recall(tests.id('today'))), 'Sam', 'AC2: the provider line''s name');
select is((select tags from api.guest_recall(tests.id('today'))), array['Regular'], 'AC2: tags');
select is((select notes from api.guest_recall(tests.id('today'))), array['Note 4', 'Note 3', 'Note 2'],
  'AC2: the three newest notes, newest first');

select is((select match from api.guest_recall(tests.id('typed'))), 'possible',
  'AC1: an online join with a guest-list phone is a possible match, not a link');
select is((select guest_id from app.visits where id = tests.id('typed')), null::uuid,
  'AC1: reading the match does not link the visit');
select is((select match from api.guest_recall(tests.id('typed_email'))), 'possible', 'an email matches too');
select is((select notes from api.guest_recall(tests.id('typed'))), '{}'::text[],
  'a possible match shows no notes before staff confirm');
select is((select tags from api.guest_recall(tests.id('typed'))), '{}'::text[], '... nor tags');
select is((select last_service is null and last_provider is null and last_visit_at is null
           from api.guest_recall(tests.id('typed'))), true, '... nor the last visit');
select is((select past_visits from api.guest_recall(tests.id('typed'))), 2, 'the count is shown');
select is((select count(*) from api.guest_recall(tests.id('mixed'))), 0::bigint,
  'a regular''s email next to an unknown phone is not offered');
select throws_ok($$ select * from api.link_visit_guest(tests.id('finished')) $$, 'P0001', 'invalid_input',
  'a finished visit cannot be linked');
select is((select count(*) from api.guest_recall(tests.id('stranger'))), 0::bigint, 'no match, no row');
select throws_ok($$ select * from api.link_visit_guest(tests.id('stranger')) $$, 'P0001', 'invalid_input',
  'nothing to link without a match');

select is((select match from api.link_visit_guest(tests.id('typed'))), 'linked', 'AC1: staff confirm the match');
select is((select guest_id from app.visits where id = tests.id('typed')), tests.id('guest_a'), 'the visit is now Gina''s');
select is((select contact_id from app.visits where id = tests.id('typed')), null::uuid,
  'linking leaves messaging and consent alone');
select ok(exists (select 1 from app.visit_events e where e.visit_id = tests.id('typed') and e.reason = 'guest_linked'),
  'I-1: the link writes a visit event');
select is((select e.payload ->> 'guest_id' from app.visit_events e
           where e.visit_id = tests.id('typed') and e.reason = 'guest_linked'), tests.id('guest_a')::text,
  'the event names the linked guest');
select is((select tags from api.guest_recall(tests.id('typed'))), array['Regular'], 'once linked, the details show');
select is((select match from api.link_visit_guest(tests.id('typed'))), 'linked', 'a repeat link is a no-op');

-- Queue scope: a member limited to another line cannot read this one.
select tests.as_postgres();
insert into app.queues (id, org_id, location_id, name, ticket_prefix)
  values (tests.new_id('queue_a2'), tests.id('org_a'), tests.id('loc_a'), 'Second line', 'B');
select tests.create_user('scoped');
insert into app.memberships (org_id, user_id, role, queue_ids)
  values (tests.id('org_a'), tests.id('scoped'), 'staff', array[tests.id('queue_a2')]);
update app.organizations set scope_staff_to_lines = true where id = tests.id('org_a');
select tests.as_user(tests.id('scoped'));
select throws_ok($$ select * from api.guest_recall(tests.id('today')) $$, 'P0001', 'not_found',
  'queue-scoped staff cannot read a visit outside their lines');

-- Cross-tenant and anon.
select tests.act_as('other_owner');
select throws_ok($$ select * from api.guest_recall(tests.id('today')) $$, 'P0001', 'not_found',
  'AC4: org B cannot read an org A guest''s history');
select throws_ok($$ select * from api.link_visit_guest(tests.id('typed_email')) $$, 'P0001', 'not_found',
  'AC4: org B cannot link an org A visit');
select tests.as_anon();
select throws_ok($$ select * from api.guest_recall(tests.id('today')) $$, '42501', null, 'anon cannot call guest_recall');

-- Erasure: an anonymized guest is neither shown nor matched.
select tests.as_postgres();
update app.guests set anonymized_at = now() where id = tests.id('guest_a');
select tests.act_as('staff');
select is((select count(*) from api.guest_recall(tests.id('today'))), 0::bigint, 'AC3: an erased guest shows nothing');
select is((select count(*) from api.guest_recall(tests.id('typed_email'))), 0::bigint, 'AC3: an erased guest is never matched');

select * from finish();
rollback;
