-- #174: the details table's raw values come with a guest email job.
begin;
\ir ../helpers/_setup.psql
select plan(4);
select tests.create_world();
update app.locations set tz = (select name from pg_timezone_names where extract(hour from now() at time zone name) = 12 and name !~ '^(posix|Etc|SystemV)' limit 1);
insert into app.guest_contacts (id, org_id, guest_id, channel, value, created_source) values
  (tests.new_id('email_c'), tests.id('org_a'), tests.id('guest_a'), 'email', 'guest@example.com', 'online');
delete from app.notifications;
insert into app.notifications (id, org_id, visit_id, channel, recipient_ref, template_key, template_version, vars, dedupe_key) values
  (tests.new_id('n_email'), tests.id('org_a'), tests.id('visit_a'), 'email', tests.id('email_c'), 'called', 1, '{}', 'n_email');
update app.notifications set created_at = now() - interval '1 minute', next_attempt_at = now() - interval '1 minute';
select tests.new_visit('v2', 'queue_a');

create table tests.jobs of api.outbox_job;
grant all on tests.jobs to service_role;
select tests.as_service();
insert into tests.jobs select * from api.claim_outbox(50, 60);
select tests.as_postgres();

select is((select vars -> 'brand_ahead' from tests.jobs where id = tests.id('n_email')),
  (select to_jsonb(greatest(private.visit_position(v) - 1, 0)) from app.visits v where v.id = tests.id('visit_a')),
  'a waiting visit carries the people ahead of it');
select ok((select vars ? 'brand_eta' from tests.jobs where id = tests.id('n_email'))
  = (select eta_state is not null from private.visit_eta(tests.id('visit_a'))),
  'and the database estimate exactly when there is one');
select is((select vars ->> 'brand_service' from tests.jobs where id = tests.id('n_email')),
  (select sv.name from app.visits v join app.services sv on sv.id = v.service_id where v.id = tests.id('visit_a')),
  'and the service name');
select is((select vars ? 'brand_when' from tests.jobs where id = tests.id('n_email')), false, 'a visit has no appointment time');

select * from finish();
rollback;
