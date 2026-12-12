-- #137/#138 location finder: org public slug, redirects, location address parts and api.get_org_directory.
begin;
\ir ../helpers/_setup.psql
select plan(28);
select tests.create_world();

-- A second listed location and an unlisted back office for org A; org B has its own finder.
insert into app.locations (id, org_id, name, slug, tz, address, contact, city, region, postal_code, country_code, lat, lng)
values (tests.new_id('loc_a2'), tests.id('org_a'), 'Downtown', 'test-downtown', 'America/New_York',
        '1 Main St', 'call 555-0100', 'Springfield', 'IL', '62701', 'US', 39.8, -89.6),
       (tests.new_id('loc_a3'), tests.id('org_a'), 'Back office', 'test-back-office', 'America/New_York',
        null, null, null, null, null, null, null, null);
update app.locations set listed = false where id = tests.id('loc_a3');
insert into app.queues (id, org_id, location_id, name, ticket_prefix)
values (tests.new_id('queue_a2'), tests.id('org_a'), tests.id('loc_a2'), 'Walk-ins', 'D');

-- Setting the slug: admins can, staff cannot, and the format is checked.
select tests.as_user(tests.id('staff'));
update app.organizations set public_slug = 'acme' where id = tests.id('org_a');
select tests.as_postgres();
select is((select public_slug from app.organizations where id = tests.id('org_a')), null, 'staff cannot set the public slug');
select tests.as_user(tests.id('admin'));
select lives_ok($$ update app.organizations set public_slug = 'acme' where id = tests.id('org_a') $$, 'an admin sets the public slug');
select throws_ok($$ update app.organizations set public_slug = 'Not A Slug' where id = tests.id('org_a') $$,
  '23514', null, 'the slug format is checked');
select tests.as_user(tests.id('other_owner'));
select throws_ok($$ update app.organizations set public_slug = 'acme' where id = tests.id('org_b') $$,
  '23505', null, 'another org cannot take a slug in use');
update app.organizations set public_slug = 'acme-b' where id = tests.id('org_a');
select tests.as_postgres();
select is((select public_slug from app.organizations where id = tests.id('org_a')), 'acme', 'cross-tenant: org B cannot change org A''s slug');
select tests.as_user(tests.id('other_owner'));
update app.organizations set public_slug = 'bravo' where id = tests.id('org_b');

-- Address parts: admins write them, staff cannot, other orgs cannot.
select tests.as_user(tests.id('admin'));
select lives_ok($$ update app.locations set city = 'Shelbyville', postal_code = '62565', region = 'IL' where id = tests.id('loc_a') $$,
  'an admin sets the address parts');
select tests.as_user(tests.id('staff'));
update app.locations set city = 'Nowhere' where id = tests.id('loc_a');
select tests.as_user(tests.id('other_owner'));
update app.locations set city = 'Nowhere', listed = false where id = tests.id('loc_a');
select tests.as_postgres();
select is((select concat_ws('/', city, listed) from app.locations where id = tests.id('loc_a')), 'Shelbyville/t',
  'staff and another org cannot change the address parts or listed flag');
select throws_ok($$ update app.locations set city = ' ' where id = tests.id('loc_a') $$, '23514', null, 'a blank city is refused');

-- The directory, as anon.
create table tests.dir as select * from api.get_org_directory('acme');
grant all on tests.dir to anon;
create table tests.dir_locs as select (unnest(locations)).* from tests.dir;
select is((select org_name from tests.dir), 'Org A', 'the directory names the organization');
select is((select count(*)::int from tests.dir_locs), 2, 'listed locations only');
select ok(not exists (select 1 from tests.dir_locs where id = tests.id('loc_a3')), 'an unlisted location is absent');
select ok(not exists (select 1 from tests.dir_locs where id = tests.id('loc_b')), 'cross-tenant: another org''s location is absent');
select is((select concat_ws('|', slug, city, region, postal_code, country_code, lat, lng, joinable, bookable)
           from tests.dir_locs where id = tests.id('loc_a2')),
  'test-downtown|Springfield|IL|62701|US|39.8|-89.6|t|f', 'a card has its address parts, position, and what it offers');
select is((select hours from tests.dir_locs where id = tests.id('loc_a')),
  '[{"opens": "09:00:00", "closes": "17:00:00", "weekday": 1}]'::jsonb, 'weekly hours are included');
select is((select array_agg(a.attname::text order by a.attnum) from pg_attribute a
           where a.attrelid = 'api.directory_location'::regtype::text::regclass and a.attnum > 0 and not a.attisdropped),
  array['id', 'slug', 'name', 'address', 'city', 'region', 'postal_code', 'country_code', 'lat', 'lng', 'tz',
        'hours', 'joinable', 'bookable'], 'the row type has no contact details or guest data');

select tests.as_anon();
select lives_ok($$ select * from api.get_org_directory('acme') $$, 'anon can read the directory');
select is((select public_slug from api.get_org_directory('acme')), 'acme', 'the current slug is returned');
select throws_ok($$ select * from api.get_org_directory('no-such-org') $$, 'P0001', 'not_found', 'an unknown slug is not_found');
select throws_ok($$ select * from app.org_slug_redirects $$, '42501', null, 'anon has no table access to redirects');

-- Renames: the old slug resolves, another org cannot claim it, taking it back works.
select tests.as_user(tests.id('admin'));
update app.organizations set public_slug = 'acme-co' where id = tests.id('org_a');
select tests.as_anon();
select is((select public_slug from api.get_org_directory('acme')), 'acme-co', 'a former slug resolves to the current one');
select tests.as_user(tests.id('other_owner'));
select throws_ok($$ update app.organizations set public_slug = 'acme' where id = tests.id('org_b') $$,
  'P0001', 'slug_taken', 'another org cannot take a former slug');
select tests.as_user(tests.id('admin'));
select lives_ok($$ update app.organizations set public_slug = 'acme' where id = tests.id('org_a') $$, 'an org can take its own former slug back');
select tests.as_postgres();
select is((select array_agg(old_slug order by old_slug) from app.org_slug_redirects where org_id = tests.id('org_a')),
  array['acme-co', 'old-org-a'], 'the slug in use is no longer a redirect');

-- Renaming in a loop keeps only the five most recent former slugs.
select tests.as_user(tests.id('admin'));
do $$ begin
  for n in 1..7 loop
    update app.organizations set public_slug = 'acme-' || n where id = tests.id('org_a');
  end loop;
end $$;
select tests.as_postgres();
select is((select array_agg(old_slug order by old_slug) from app.org_slug_redirects where org_id = tests.id('org_a')),
  array['acme-2', 'acme-3', 'acme-4', 'acme-5', 'acme-6'], 'only the five most recent former slugs are kept');
select throws_ok($$ insert into app.organizations (name, public_slug) values ('Squatter', 'acme-6') $$,
  'P0001', 'slug_taken', 'a new org cannot be created with another org''s former slug');
update app.organizations set public_slug = 'acme' where id = tests.id('org_a');

-- Switched off, suspended or pending deletion: not_found.
update app.organizations set status = 'suspended' where id = tests.id('org_a');
select tests.as_anon();
select throws_ok($$ select * from api.get_org_directory('acme') $$, 'P0001', 'not_found', 'a suspended org is not_found');
select tests.as_postgres();
update app.organizations set status = 'pending_deletion' where id = tests.id('org_a');
select tests.as_anon();
select throws_ok($$ select * from api.get_org_directory('acme-7') $$, 'P0001', 'not_found', 'an org pending deletion is not_found, by a former slug too');
select tests.as_postgres();
update app.organizations set status = 'active', public_slug = null where id = tests.id('org_a');
select tests.as_anon();
select throws_ok($$ select * from api.get_org_directory('acme-7') $$, 'P0001', 'not_found', 'clearing the slug switches the finder off, old slugs too');

select * from finish();
rollback;
