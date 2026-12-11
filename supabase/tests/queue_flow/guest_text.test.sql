-- #281: a business's own guest wording (org-wide, per-location override) and offered guest languages.
begin;
\ir ../helpers/_setup.psql
select plan(42);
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
create table tests.slug as select slug from app.locations where id = tests.id('loc_a');

-- AC1: nothing set, nothing sent.
select is(private.location_guest_text(tests.id('loc_a')), '{}'::jsonb, 'no overrides by default');
select is((api.get_location_public((select slug from tests.slug))).guest_text, '{}'::jsonb,
  'AC1: the public payload carries an empty map');
select is((api.get_location_public((select slug from tests.slug))).guest_locales,
  private.guest_languages(), 'every guest language is offered by default');

-- Owners and admins write; the CHECK validates.
select tests.act_as('owner');
select lives_ok($$ update app.organizations set guest_text =
  '{"en": {"guest-join:join.title": "Welcome to Gil''s", "kiosk:kiosk.title": "Tap to join"}, "es": {"guest-join:join.title": "Bienvenido"}}'
  where id = tests.id('org_a') $$, 'an owner saves org-wide wording');
select tests.act_as('admin');
select lives_ok($$ update app.locations set guest_text = '{"es": {"guest-join:join.title": "Bienvenido a la tienda"}}',
  guest_locales = '{en,zh}' where id = tests.id('loc_a') $$, 'an admin saves location wording and languages');
select lives_ok($$ update app.locations set guest_text = '{"en": {"guest-status:status.ahead": "{{count, number}} ahead of you"}}'
  where id = tests.id('loc_b') $$, 'placeholders, with or without a format, are allowed');

select is(tests.error_of($$ update app.locations set guest_text = '{"xx": {"guest-join:join.title": "x"}}' where id = tests.id('loc_a') $$),
  '23514', 'an unsupported language is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"staff:queue.title": "x"}}' where id = tests.id('loc_a') $$),
  '23514', 'a key outside the guest namespaces is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": ""}}' where id = tests.id('loc_a') $$),
  '23514', 'an empty text is rejected');
select is(tests.error_of($$ update app.locations set guest_text = jsonb_build_object('en', jsonb_build_object('guest-join:join.title', repeat('a', 301))) where id = tests.id('loc_a') $$),
  '23514', 'a text over 300 characters is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "<b>Hi</b>"}}' where id = tests.id('loc_a') $$),
  '23514', 'markup is rejected');
select is(tests.error_of($$ update app.locations set guest_text = jsonb_build_object('en', jsonb_build_object('guest-join:join.title', E'Line one\nline two')) where id = tests.id('loc_a') $$),
  '23514', 'a line break is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Hi {name}"}}' where id = tests.id('loc_a') $$),
  '23514', 'braces outside a {{placeholder}} are rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Hi {{ name }"}}' where id = tests.id('loc_a') $$),
  '23514', 'a broken placeholder is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Pay at bit.ly/x"}}' where id = tests.id('loc_a') $$),
  '23514', 'a link is rejected (SMS text rules)');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Call 415 555 0100"}}' where id = tests.id('loc_a') $$),
  '23514', 'a phone number is rejected (SMS text rules)');
select is(tests.error_of($$ update app.organizations set guest_text = '{"en": {"guest-join:join.title": "Big sale today"}}' where id = tests.id('org_a') $$),
  '23514', 'a blocklisted term is rejected on the org too');
-- Look-alike links and numbers (security review): refused on public pages.
select is(tests.error_of($$ update app.locations set guest_text = jsonb_build_object('en', jsonb_build_object('guest-join:join.title', 'Pay at ' || chr(8238) || 'moc.knab')) where id = tests.id('loc_a') $$),
  '23514', 'a right-to-left override character is rejected');
select is(tests.error_of($$ update app.locations set guest_text = jsonb_build_object('en', jsonb_build_object('guest-join:join.title', 'Hi' || chr(8203) || 'there')) where id = tests.id('loc_a') $$),
  '23514', 'a zero-width character is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Go to evil。com"}}' where id = tests.id('loc_a') $$),
  '23514', 'an ideographic full stop domain is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Visit pаypal.cоm now"}}' where id = tests.id('loc_a') $$),
  '23514', 'a Cyrillic look-alike domain is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Visit evil.ru"}}' where id = tests.id('loc_a') $$),
  '23514', 'a domain with any ending is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest-join:join.title": "Call 555/123/4567"}}' where id = tests.id('loc_a') $$),
  '23514', 'a phone number with slashes is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"ar": {"guest-join:join.title": "اتصل ٥٥٥١٢٣٤٥٦٧"}}' where id = tests.id('loc_a') $$),
  '23514', 'a phone number in Arabic-Indic digits is rejected');
select is(tests.error_of($$ update app.locations set guest_text = '{"en": {"guest:__proto__.x": "x"}}' where id = tests.id('loc_a') $$),
  '23514', 'a prototype key is rejected');
select is(tests.error_of($$ update app.locations set guest_text = jsonb_build_object('en',
    (select jsonb_object_agg('guest-join:k' || i, 'Hello') from generate_series(1, 401) i)) where id = tests.id('loc_a') $$),
  '23514', 'more than 400 keys in a language is rejected');
select lives_ok($$ update app.locations set guest_text = '{"zh": {"guest-join:join.title": "欢迎。请排队"}, "ar": {"guest-join:join.title": "مرحبا بكم. انتظر دورك"}, "en": {"guest-join:join.title": "Open 9-5, Mon-Fri. Thanks!"}}'
  where id = tests.id('loc_b') $$, 'ordinary Chinese, Arabic and English sentences save');
select is(tests.error_of($$ update app.locations set guest_locales = '{}' where id = tests.id('loc_a') $$),
  '23514', 'an empty language list is rejected');
select is(tests.error_of($$ update app.locations set guest_locales = '{en,xx}' where id = tests.id('loc_a') $$),
  '23514', 'an unsupported language in the list is rejected');
select is(tests.error_of($$ update app.locations set guest_locales = '{en,en}' where id = tests.id('loc_a') $$),
  '23514', 'a repeated language is rejected');

-- AC7 cross-tenant, and roles below admin, change nothing.
select tests.act_as('other_owner');
select is(tests.rows_changed($$ update app.locations set guest_text = '{}' where id = tests.id('loc_a') $$), 0,
  'AC7: an owner of org B updates no location wording in org A');
select is(tests.rows_changed($$ update app.organizations set guest_text = '{}' where id = tests.id('org_a') $$), 0,
  'AC7: an owner of org B updates no org wording in org A');
select tests.act_as('staff');
select is(tests.rows_changed($$ update app.locations set guest_text = '{}' where id = tests.id('loc_a') $$), 0,
  'staff cannot change wording');

-- AC2: the merged map; a location key wins, other org keys stay, and languages stay apart.
select tests.as_postgres();
select is(private.location_guest_text(tests.id('loc_a')) -> 'es' ->> 'guest-join:join.title', 'Bienvenido a la tienda',
  'AC2: the location''s Spanish text wins over the org''s');
select is(private.location_guest_text(tests.id('loc_a')) -> 'en' ->> 'kiosk:kiosk.title', 'Tap to join',
  'an org text the location does not override still applies');
select is(private.location_guest_text(tests.id('loc_a')) -> 'en' ->> 'guest-join:join.title', 'Welcome to Gil''s',
  'the English text is kept apart from the Spanish one');
select is((select private.location_guest_text(l.id) -> 'en' from app.locations l where l.org_id = tests.id('org_b') limit 1), null,
  'AC7: another org''s locations get none of org A''s wording');

-- Delivered to anon through the location, the visit and (for devices) the TV board.
delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
create table tests.tok (token text);
grant all on tests.tok to anon;
grant select on all tables in schema tests to anon;
select set_config('request.headers', '{"x-real-ip": "198.51.100.91"}', true);
select tests.as_anon();
select is((api.get_location_public((select slug from tests.slug))).guest_locales, '{en,zh}'::text[],
  'AC4: the payload lists only the enabled languages');
insert into tests.tok select (api.join_queue(tests.id('queue_a'), null, 'Gil', null, null, 1, 'es', gen_random_uuid())).token;
select is((api.get_visit_status((select token from tests.tok))).guest_text -> 'es' ->> 'guest-join:join.title',
  'Bienvenido a la tienda', 'api.get_visit_status carries the wording');
select tests.as_postgres();
select tests.act_as('display');
select is((api.display_snapshot(tests.id('loc_a'))).guest_text -> 'en' ->> 'kiosk:kiosk.title', 'Tap to join',
  'the TV board snapshot carries the wording');

-- The checks run on EVERY update of these rows: each writing role must be able to run them.
select tests.as_postgres();
set local role service_role;
select lives_ok($$ update app.locations set announce_repeat = 2 where id = tests.id('loc_a') $$,
  'service_role can update a location (the wording checks can run)');
select lives_ok($$ update app.organizations set brand_primary = brand_primary where id = tests.id('org_a') $$,
  'service_role can update an organization (the wording checks can run)');

select * from finish();
rollback;
