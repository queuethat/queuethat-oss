-- #273: a catalog template's default status labels land on a location that has none; others are left alone.
begin;
\ir ../helpers/_setup.psql
select plan(5);
select tests.create_world();

select is((select payload -> 'status_labels' -> 'called' ->> 'en' from app.template_catalog where key = 'auto_repair' order by version desc limit 1),
  'Your car is ready', 'the newest auto_repair ships "Your car is ready"');

insert into app.locations (id, org_id, name, slug, tz) values
  (tests.new_id('loc_fresh'), tests.id('org_a'), 'Fresh', 'fresh-sl', 'America/New_York'),
  (tests.new_id('loc_own'), tests.id('org_a'), 'Own words', 'own-sl', 'America/New_York');
update app.locations set status_labels = '{"called": {"en": "Come on in"}}' where id = tests.id('loc_own');

select tests.act_as('admin');
select lives_ok($$ select api.apply_industry_template(tests.id('loc_fresh'), 'auto_repair', gen_random_uuid()) $$, 'apply on a fresh location');
select lives_ok($$ select api.apply_industry_template(tests.id('loc_own'), 'auto_repair', gen_random_uuid()) $$, 'apply on a location with its own labels');
select tests.as_postgres();
select is((select status_labels -> 'called' ->> 'es' from app.locations where id = tests.id('loc_fresh')), 'Su coche está listo',
  'the fresh location got the template words');
select is((select status_labels::text from app.locations where id = tests.id('loc_own')), '{"called": {"en": "Come on in"}}',
  'a location with its own words keeps them');

select * from finish();
rollback;
