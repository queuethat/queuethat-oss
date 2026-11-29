-- #180: per-screen board settings.
begin;
\ir ../helpers/_setup.psql
select plan(13);
select tests.create_world();

create function tests.error_of(p_sql text) returns text
language plpgsql as $$
begin execute p_sql; return 'ok'; exception when others then return sqlerrm; end $$;
grant execute on function tests.error_of(text) to authenticated;
create function tests.set_display(p_device text, p_settings text) returns text
language sql as $$
  select tests.error_of(format('select api.set_device_display(%L, %L)', tests.id(p_device), p_settings)) $$;
grant execute on function tests.set_display(text, text) to authenticated;

select tests.act_as('display');
select is(api.device_display_config() - 'org_name',
  '{"layout":"focus","theme":"light","show_queue_names":true,"sound":"off","logo_url":null,"hide_product_branding":false}'::jsonb,
  'a new display starts on Focus, light, queue names on, sound off');
select is(api.device_display_config() ->> 'org_name',
  (select name from app.organizations where id = tests.id('org_a')), 'and gets its own business name');
select is(tests.set_display('display_device', '{"theme":"dark"}'), 'not_found', 'a display cannot change its own settings');

select tests.act_as('staff');
select is(tests.set_display('display_device', '{"theme":"dark"}'), 'not_found', 'staff cannot change a display');
select tests.act_as('other_owner');
select is(tests.set_display('display_device', '{"theme":"dark"}'), 'not_found', 'another org cannot change it');
select is(tests.error_of('select api.device_display_config()'), 'not_found', 'a person is not a display');

select tests.act_as('admin');
select is(tests.set_display('display_device', '{"layout":"board","theme":"dark","show_queue_names":false,"sound":"chime"}'),
  'ok', 'an admin sets all four');
select is(tests.set_display('display_device', '{"layout":"spotlight"}'), 'ok', 'or just one');
select is(tests.set_display('display_device', '{"layout":"grid"}'), 'invalid_input', 'an unknown layout is rejected');
select is(tests.set_display('display_device', '{"colour":"red"}'), 'invalid_input', 'an unknown key is rejected');
select is(tests.set_display('kiosk_device', '{"theme":"dark"}'), 'invalid_input', 'a kiosk has no board');

select tests.act_as('display');
select is(api.device_display_config() - 'org_name' - 'logo_url' - 'hide_product_branding',
  '{"layout":"spotlight","theme":"dark","show_queue_names":false,"sound":"chime"}'::jsonb,
  'the display reads the new settings, with the untouched keys kept');
select tests.act_as('kiosk');
select is(tests.error_of('select api.device_display_config()'), 'not_found', 'a kiosk has no board config');
select * from finish();
rollback;
