-- One capability list per location (#175): the database resolves what a location can do from the
-- plan's entitlements plus setup state; the public location read and the staff text badge use it.
begin;
\ir ../helpers/_setup.psql
select plan(9);
select tests.create_world();
select tests.as_postgres();

create table tests.slug as select slug from app.locations where id = tests.id('loc_a');
grant select on tests.slug to anon;

select is(private.location_capabilities(tests.id('loc_a')) ->> 'texting', 'false',
  'texting is off until the business switches text messages on');
select is(private.location_capabilities(gen_random_uuid()), null::jsonb, 'an unknown location has no capabilities');

insert into app.provider_settings (org_id, channel, provider, mode, enabled, verified_at)
values (tests.id('org_a'), 'sms', 'dev', 'own', true, now());
select is(private.location_capabilities(tests.id('loc_a')) ->> 'texting', 'true', 'switched on and the plan allows paid channels: texting is on');

-- The plan stops allowing paid channels: the setting stays but texting is off.
insert into app.org_entitlements (org_id, key, value, reason)
values (tests.id('org_a'), 'paid_channels', 'false', 'free plan');
select is(private.location_capabilities(tests.id('loc_a')) ->> 'texting', 'false', 'a plan without paid channels turns texting off');
select tests.as_anon();
select is((api.get_location_public((select slug from tests.slug))).capabilities ->> 'texting', 'false', 'guests read the same answer');
select ok(not exists (select 1 from pg_attribute where attrelid = (select typrelid from pg_type where oid = 'api.location_public'::regtype) and attname = 'sms_enabled' and not attisdropped), 'the duplicate sms_enabled field is gone');

-- Staff badge: a guest with a number at a location that cannot text is "texting_off", not "no_consent".
select tests.as_postgres();
update app.visits set guest_phone_e164 = '+14155550155'
 where id = (select id from app.visits where location_id = tests.id('loc_a') and status in ('waiting', 'expected') limit 1);
select tests.act_as('staff');
select ok(exists (select 1 from api.visit_text_states(tests.id('loc_a')) where text_state = 'texting_off'),
  'a number at a location that cannot text shows texting_off');
select tests.as_postgres();
delete from app.org_entitlements where org_id = tests.id('org_a') and key = 'paid_channels';
select tests.act_as('staff');
select ok(not exists (select 1 from api.visit_text_states(tests.id('loc_a')) where text_state = 'texting_off'),
  'once texting is on it no longer does');
select tests.as_postgres();
select ok(not has_function_privilege('anon', 'private.location_capabilities(uuid)', 'execute'),
  'the resolver itself is not callable by guests');

select * from finish();
rollback;
