-- A status link must be able to brand itself on any device: the status carries the location's public slug.
begin;
\ir ../helpers/_setup.psql
select plan(3);
select tests.create_world();

delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
create table tests.tokens (name text primary key, token text);
grant select on all tables in schema tests to anon, authenticated;
grant insert on tests.tokens to anon;
select set_config('request.headers', '{"x-real-ip": "198.51.100.91"}', true);

create temp table slugs as select (select slug from app.locations where id = tests.id('loc_a')) as a, (select slug from app.locations where id = tests.id('loc_b')) as b;
grant select on slugs to anon;
select tests.as_anon();
insert into tests.tokens (name, token)
  select 'ann', (api.join_queue(tests.id('queue_a'), null, 'Ann', null, null, 1, 'en', gen_random_uuid())).token;
select is((api.get_visit_status((select token from tests.tokens where name = 'ann'))).location_slug,
  (select a from slugs), 'the status carries its own location''s slug');
select isnt((api.get_visit_status((select token from tests.tokens where name = 'ann'))).location_slug,
  (select b from slugs), 'and not another tenant''s');
select is((api.get_location_public((api.get_visit_status((select token from tests.tokens where name = 'ann'))).location_slug)).id,
  tests.id('loc_a'), 'the slug opens the public location page');
select * from finish();
rollback;
