-- #173 AC5: the default appointment emails carry the add-to-calendar link beside the change-or-cancel link.
begin;
\ir ../helpers/_setup.psql
select plan(2);
select tests.create_world();
select is((select count(*)::int from app.notification_templates
           where org_id is null and queue_id is null and channel = 'email'
             and trigger in ('appointment_reminder', 'appointment_confirmed')
             and body like '%{manage_url}%' and body like '%[Add it to your calendar: {calendar_url}]%'), 2,
  'the confirmation and the reminder email both offer {calendar_url} as an optional sentence');
select is((select count(*)::int from app.notification_templates
           where channel <> 'email' and body like '%{calendar_url}%'), 0, 'texts and pushes carry no link');
select * from finish();
rollback;
