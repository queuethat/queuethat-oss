-- #273: per-location status labels (display only; the state machine is untouched).
begin;
\ir ../helpers/_setup.psql
select plan(26);
select tests.create_world();

create function tests.error_of(p_sql text) returns text
language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlstate; end $$;
grant execute on function tests.error_of(text) to authenticated;
create function tests.rows_changed(p_sql text) returns int
language plpgsql as $$
declare n int;
begin execute p_sql; get diagnostics n = row_count; return n; end $$;
grant execute on function tests.rows_changed(text) to authenticated;

select is((select status_labels::text from app.locations where id = tests.id('loc_a')), '{}', 'no overrides by default');

-- Resolver: override in the reader's language, else the built-in default in that language.
select is(private.status_label('{"called": {"en": "Your car is ready"}}', 'called', 'en'), 'Your car is ready', 'override wins');
select is(private.status_label('{"called": {"en": "Your car is ready"}}', 'called', 'es'), 'Llamado',
  'no Spanish override: the Spanish default, never the English override');
select is(private.status_label('{}', 'serving', 'de'), 'Wird bedient', 'German default');
select is(private.status_label('{}', 'called', 'fr'), 'Appelé', 'French default');
select is(private.status_label('{}', 'waiting', 'pt'), 'Waiting', 'a language without defaults falls back to English');

-- Admins save; the CHECK validates.
select tests.act_as('admin');
select lives_ok($$ update app.locations set status_labels =
  '{"called": {"en": "Your car is ready", "es": "Su coche está listo"}, "served": {"en": "Picked up"}}'
  where id = tests.id('loc_a') $$, 'an admin saves labels for two states');
select is(tests.error_of($$ update app.locations set status_labels = '{"flying": {"en": "x"}}' where id = tests.id('loc_a') $$),
  '23514', 'an unknown state is rejected');
select is(tests.error_of($$ update app.locations set status_labels = '{"called": {"xx": "x"}}' where id = tests.id('loc_a') $$),
  '23514', 'an unsupported language is rejected');
select is(tests.error_of($$ update app.locations set status_labels = '{"called": {"en": "{{ticket}}"}}' where id = tests.id('loc_a') $$),
  '23514', 'template syntax in a label is rejected');
select is(tests.error_of($$ update app.locations set status_labels = '{"called": {"en": ""}}' where id = tests.id('loc_a') $$),
  '23514', 'an empty label is rejected');
select is(tests.error_of($$ update app.locations set status_labels = jsonb_build_object('called', jsonb_build_object('en', repeat('a', 41))) where id = tests.id('loc_a') $$),
  '23514', 'a label over 40 characters is rejected');

-- Cross-tenant and non-admin writes change nothing.
select tests.act_as('other_owner');
select is(tests.rows_changed($$ update app.locations set status_labels = '{}' where id = tests.id('loc_a') $$), 0,
  'an owner of org B updates nothing in org A');
select tests.act_as('display');
select is(tests.rows_changed($$ update app.locations set status_labels = '{}' where id = tests.id('loc_a') $$), 0,
  'a display cannot change labels');

-- A guest's status carries the location's map; a template gets the resolved label.
select tests.as_postgres();
delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
create table tests.tok (token text);
grant all on tests.tok to anon;
grant select on all tables in schema tests to anon;
select set_config('request.headers', '{"x-real-ip": "198.51.100.89"}', true);
select tests.as_anon();
insert into tests.tok select (api.join_queue(tests.id('queue_a'), null, 'Gil', null, null, 1, 'es', gen_random_uuid())).token;
select is((api.get_visit_status((select token from tests.tok))).status_labels -> 'called' ->> 'en', 'Your car is ready',
  'api.get_visit_status returns the location''s labels');
select tests.as_postgres();
select is((select private.status_label(l.status_labels, 'called', v.locale)
           from app.visits v join app.locations l on l.id = v.location_id
           where v.guest_token_hash = private.token_hash((select token from tests.tok))),
  'Su coche está listo', 'a message to a Spanish guest uses the Spanish override');

select ok('status_label' = any (private.template_variables('called')), '{{status_label}} is an allowed template variable');

-- A label must not spell a link next to template text.
select throws_ok($$ select private.sms_guard(tests.id('org_a'), 'en', 'called', 'Your car is {{status_label}}.com/deal') $$,
  'P0001', 'template_guard', 'a label next to ".com" is refused in a text template');
select lives_ok($$ select private.sms_guard(tests.id('org_a'), 'en', 'called', 'Status: {{status_label}}. See {{status_link}}') $$,
  'a label on its own is fine');

-- SMS text rules apply to labels: they are dropped into texts from the shared sender.
select tests.act_as('admin');
select is(tests.error_of($$ update app.locations set status_labels = '{"called": {"en": "Pay at bit.ly/x"}}' where id = tests.id('loc_a') $$),
  '23514', 'a label with a link is rejected');
select is(tests.error_of($$ update app.locations set status_labels = '{"called": {"en": "Call 415 555 0100"}}' where id = tests.id('loc_a') $$),
  '23514', 'a label with a phone number is rejected');
select is(tests.error_of($$ update app.locations set status_labels = '{"called": {"en": "Big sale today"}}' where id = tests.id('loc_a') $$),
  '23514', 'a label with a blocklisted term is rejected');
select lives_ok($$ update app.locations set status_labels = '{"called": {"en": "Your car is ready"}}' where id = tests.id('loc_a') $$,
  'a plain label still saves');

-- The label check runs on EVERY update of a location, whoever writes it: each writing role must be
-- able to run what the check calls (a missing grant once broke every location update).
select tests.as_postgres();
set local role service_role;
select lives_ok($$ update app.locations set announce_repeat = 2 where id = tests.id('loc_a') $$,
  'service_role can update a location (the label check can run its helpers)');
select tests.as_postgres();
select tests.act_as('admin');
select lives_ok($$ update app.locations set announce_repeat = 3 where id = tests.id('loc_a') $$,
  'an admin can update an unrelated column of a location');
select tests.as_postgres();
select lives_ok($$ update app.locations set announce_repeat = 1 where id = tests.id('loc_a') $$,
  'the table owner can update a location');

select * from finish();
rollback;
