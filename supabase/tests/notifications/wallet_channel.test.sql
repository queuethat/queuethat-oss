-- W3 (#211): Wallet pass registrations are outbox recipients.
begin;
\ir ../helpers/_setup.psql
select plan(14);
select tests.create_world();
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
-- The shared fixture's own registration is not part of these cases.
delete from app.pass_registrations;

insert into app.queues (id, org_id, location_id, name, ticket_prefix) values
  (tests.new_id('queue_w'), tests.id('org_a'), tests.id('loc_a'), 'Wallet', 'W'),
  (tests.new_id('queue_wb'), tests.id('org_b'), tests.id('loc_b'), 'Wallet B', 'B');
select tests.new_visit(n, 'queue_w') from unnest(array['w1', 'w2']) n;
select tests.new_visit('wb1', 'queue_wb');
insert into app.pass_registrations (id, org_id, visit_id, device_library_id, push_token, pass_updated_at) values
  (tests.new_id('pass_w1'), tests.id('org_a'), tests.id('w1'), 'device-library-w1', repeat('ab', 16), '2026-01-01'),
  (tests.new_id('pass_wb1'), tests.id('org_b'), tests.id('wb1'), 'device-library-wb', repeat('cd', 16), '2026-01-01');

create view tests.outbox as
  select n.*, (select t.name from tests.ids t where t.id = n.visit_id) as visit
  from app.notifications n where n.dedupe_key <> 'fixture-a' and n.template_key not like 'staff\_%';

select is((select count(*)::int from tests.outbox), 0, 'registering a pass enqueues nothing');

select tests.act_as('staff');
select api.call_next(tests.id('queue_w'), tests.id('counter_a'), gen_random_uuid());
select tests.as_postgres();

select results_eq($$ select channel::text, recipient_ref, template_key, category::text, status::text from tests.outbox where visit = 'w1' $$,
  $$ values ('wallet', tests.id('pass_w1'), 'called', 'transactional', 'queued') $$,
  'a call queues one wallet row for the visit''s registration');
select is((select count(*)::int from tests.outbox where visit <> 'w1'), 0, 'nothing is queued for visits without a pass, or in another org');
select ok((select pass_updated_at > now() - interval '1 minute' from app.pass_registrations where id = tests.id('pass_w1')),
  'queuing the alert marks the pass as updated');
select is((select pass_updated_at from app.pass_registrations where id = tests.id('pass_wb1')), timestamptz '2026-01-01', '... only that registration');

-- The dispatcher gets the push token and no consent hurdle.
update app.notifications set next_attempt_at = now() - interval '1 minute';
select tests.as_service();
create temp table claimed as select * from api.claim_outbox(50, 60);
grant select on claimed to postgres;
select tests.as_postgres();
select is((select recipient from claimed where channel = 'wallet'),
  jsonb_build_object('kind', 'wallet', 'push_token', repeat('ab', 16)), 'claim_outbox hands over the registration''s push token');
select is((select has_consent and not is_suppressed from claimed where channel = 'wallet'), true, 'a pass is its own opt-in');
select is((select count(*)::int from app.notifications where channel = 'wallet' and recipient_hash is not null), 0, 'no address hash is kept for a pass');

-- 410 from APNs: the registration goes, with no suppression row.
select tests.as_service();
select api.report_outbox_result((select id from claimed where channel = 'wallet'), '{"status": "gone", "error_code": "http_410", "provider": "apns-wallet"}');
select tests.as_postgres();
select is((select count(*)::int from app.pass_registrations where id = tests.id('pass_w1')), 0, 'a gone result deletes the registration');
select is((select count(*)::int from app.suppressions where channel::text = 'wallet'), 0, 'and suppresses nothing');

-- An announcement never reaches a pass, and a finished visit's alert is no longer relevant.
insert into app.pass_registrations (id, org_id, visit_id, device_library_id, push_token)
values (tests.new_id('pass_w2'), tests.id('org_a'), tests.id('w2'), 'device-library-w2', repeat('ef', 16));
select private.enqueue_notification((select v from app.visits v where v.id = tests.id('w2')), null, 'broadcast', 'bc1', '{"message": "hi"}');
select is((select count(*)::int from tests.outbox where visit = 'w2' and channel = 'wallet'), 0, 'broadcasts are not sent to passes');
select private.enqueue_notification((select v from app.visits v where v.id = tests.id('w2')), null, 'almost_up', 'au1', '{}');
select is((select count(*)::int from tests.outbox where visit = 'w2' and channel = 'wallet' and template_key = 'almost_up'), 1, 'almost_up reaches the pass');
select is(api.outbox_still_relevant((select id from tests.outbox where visit = 'w2' and channel = 'wallet')), true, 'and is relevant while the visit waits');
select is((select count(*)::int from app.notifications n where n.channel = 'wallet' and n.org_id = tests.id('org_b')), 0, 'org B has none');

select * from finish();
rollback;
