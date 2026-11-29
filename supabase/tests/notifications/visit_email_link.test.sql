-- #174: a visit email carries a one-off link to the live ticket; it opens that visit only.
begin;
\ir ../helpers/_setup.psql
select plan(7);
select tests.create_world();
update app.locations set tz = (select name from pg_timezone_names where extract(hour from now() at time zone name) = 12 and name !~ '^(posix|Etc|SystemV)' limit 1);

insert into app.guest_contacts (id, org_id, guest_id, channel, value, created_source) values
  (tests.new_id('email_c'), tests.id('org_a'), tests.id('guest_a'), 'email', 'guest@example.com', 'online');
delete from app.notifications;
insert into app.notifications (id, org_id, visit_id, channel, recipient_ref, template_key, template_version, vars, dedupe_key) values
  (tests.new_id('n_email'), tests.id('org_a'), tests.id('visit_a'), 'email', tests.id('email_c'), 'called', 1, '{}', 'n_email');
update app.notifications set created_at = now() - interval '1 minute', next_attempt_at = now() - interval '1 minute';

create table tests.jobs of api.outbox_job;
grant all on tests.jobs to service_role;
select tests.as_service();
insert into tests.jobs select * from api.claim_outbox(50, 60);
select tests.as_postgres();

select matches((select status_url from tests.jobs where id = tests.id('n_email')), '^/v/[A-Za-z0-9_-]{32}$',
  'a visit email is claimed with a one-off /v/ link');
select is((select count(*)::int from app.visit_link_tokens where visit_id = tests.id('visit_a')), 1,
  'only its hash is stored, one row for the message');
select ok(not exists (select 1 from app.visit_link_tokens t join tests.jobs j on j.status_url = '/v/' || encode(t.token_hash, 'hex')),
  'the stored value is not the link itself');

create table tests.link as select substr(status_url, 4) as token from tests.jobs where id = tests.id('n_email');
create table tests.ticket as select display_ticket from app.visits where id = tests.id('visit_a');
grant select on tests.link, tests.ticket to anon;
select tests.as_anon();
select is((select (api.get_visit_status((select token from tests.link))).display_ticket),
  (select display_ticket from tests.ticket),
  'the mailed link opens that visit''s status');
select throws_ok($$ select api.get_visit_status('not-a-real-token-0000000000000000000') $$, 'P0001', 'not_found',
  'an unknown token is still not_found');

select tests.as_postgres();
set local session_replication_role = replica;
update app.visits set status = 'served', finished_at = now() - interval '13 hours' where id = tests.id('visit_a');
set local session_replication_role = origin;
select tests.as_anon();
select throws_ok($$ select api.get_visit_status((select token from tests.link)) $$, 'P0001', 'not_found',
  'the link dies 12 hours after the visit ended');
select tests.as_postgres();
select is((select (ops.purge_visit_links())), 0, 'a link of a visit that ended 13 hours ago is kept until a day has passed');

select * from finish();
rollback;
