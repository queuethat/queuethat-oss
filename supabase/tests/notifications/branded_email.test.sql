-- #174: quiet hours hold texts only, and a guest email job carries what the branded layout needs.
begin;
\ir ../helpers/_setup.psql
select plan(8);
select tests.create_world();
-- a clock inside the quiet window would be 23:00; pick a zone where it is 23:00 now, so rows would be held
update app.locations set tz = (select name from pg_timezone_names where extract(hour from now() at time zone name) = 23 and name !~ '^(posix|Etc|SystemV)' limit 1);

select is(private.send_window_open(tests.id('loc_a'), 'almost_up', 'email'), true, 'email goes at 23:00');
select is(private.send_window_open(tests.id('loc_a'), 'almost_up', 'push'), true, 'push goes at 23:00');
select is(private.send_window_open(tests.id('loc_a'), 'almost_up', 'sms'), false, 'a text is held at 23:00');
select is(private.send_window_open(tests.id('loc_a'), 'almost_up', 'whatsapp'), false, 'whatsapp is a text and is held');

insert into app.guest_contacts (id, org_id, guest_id, channel, value, created_source) values
  (tests.new_id('email_c'), tests.id('org_a'), tests.id('guest_a'), 'email', 'guest@example.com', 'online'),
  (tests.new_id('phone_s'), tests.id('org_a'), tests.id('guest_a'), 'phone', '+14155550999', 'online');
update app.organizations set email_footer_note = 'Free parking behind the shop.' where id = tests.id('org_a');
set local session_replication_role = replica; -- a name edit would queue messages of its own
update app.visits set guest_name = 'Sam Smith' where id = tests.id('visit_a');
set local session_replication_role = origin;
delete from app.notifications;
insert into app.notifications (id, org_id, visit_id, channel, recipient_ref, template_key, template_version, vars, dedupe_key) values
  (tests.new_id('n_email'), tests.id('org_a'), tests.id('visit_a'), 'email', tests.id('email_c'), 'called', 1, '{"brand_name": "Forged"}', 'n_email'),
  (tests.new_id('n_sms'), tests.id('org_a'), tests.id('visit_a'), 'sms', tests.id('phone_s'), 'almost_up', 1, '{}', 'n_sms'),
  (tests.new_id('n_sms2'), tests.id('org_a'), tests.id('visit_a'), 'sms', tests.id('phone_s'), 'called', 1, '{}', 'n_sms2');
update app.notifications set created_at = now() - interval '1 minute', next_attempt_at = now() - interval '1 minute';

create table tests.jobs of api.outbox_job;
grant all on tests.jobs to service_role;
select tests.as_service();
insert into tests.jobs select * from api.claim_outbox(50, 60);
select tests.as_postgres();

select results_eq($$ select vars ->> 'brand_name', vars ->> 'brand_footer_note', vars ->> 'guest_first_name'
                     from tests.jobs where id = tests.id('n_email') $$,
  $$ values ((select name from app.organizations where id = tests.id('org_a')), 'Free parking behind the shop.', 'Sam') $$,
  'a guest email job carries the business name, footer note and first name, and a stored brand_name cannot override it');
select is((select vars ->> 'brand_location' from tests.jobs where id = tests.id('n_email')),
  (select name from app.locations where id = tests.id('loc_a')), 'and the location name');
select is((select vars ? 'brand_name' from tests.jobs where id = tests.id('n_sms2')), false, 'a text carries no branding vars');
select is((select count(*)::int from tests.jobs where id = tests.id('n_sms')), 0, 'at 23:00 a held text is not claimed');

select * from finish();
rollback;
