-- #274: the four drop-off templates create a jobs line whose drop-off service cannot be booked; the
-- walk-in desk stays a normal line, and applying again changes nothing.
begin;
\ir ../helpers/_setup.psql
select plan(9);
select tests.create_world();

insert into app.locations (id, org_id, name, slug, tz) values
  (tests.new_id('loc_jobs'), tests.id('org_a'), 'Jobs', 'jobs-cat', 'America/New_York');

select tests.act_as('admin');
select lives_ok($$ select api.apply_industry_template(tests.id('loc_jobs'), 'device_repair', gen_random_uuid()) $$, 'apply device_repair');
select tests.as_postgres();

select is((select kind from app.queues where location_id = tests.id('loc_jobs') and name = 'Repairs in progress'), 'jobs',
  'the template''s drop-off queue is a jobs line');
select is((select kind from app.queues where location_id = tests.id('loc_jobs') and name = 'Repair desk'), 'general',
  'the walk-in desk is still a normal line');
select is((select count(*)::int from app.queue_services qs join app.queues q on q.id = qs.queue_id
           where q.location_id = tests.id('loc_jobs') and q.name = 'Repairs in progress'), 1,
  'the jobs line offers its drop-off service');
select is((select count(*)::int from app.booking_policies bp join app.services s on s.id = bp.service_id
           where s.location_id = tests.id('loc_jobs') and s.name = 'Drop-off' and bp.bookable), 0,
  'the drop-off service is not bookable');

select tests.act_as('admin');
select lives_ok($$ select api.apply_industry_template(tests.id('loc_jobs'), 'device_repair', gen_random_uuid()) $$, 'apply again');
select tests.as_postgres();
select is((select count(*)::int from app.queues where location_id = tests.id('loc_jobs') and archived_at is null), 2,
  'applying again adds no queue');

select is((select count(*)::int from (
             select distinct on (key) key, payload from app.template_catalog
             where key in ('pharmacy', 'device_repair', 'auto_repair', 'pet_groomer') order by key, version desc) c
           where exists (select 1 from jsonb_array_elements(c.payload -> 'queues') q where q ->> 'kind' = 'jobs')), 4,
  'the newest pharmacy, device_repair, auto_repair and pet_groomer each ship a jobs line');

-- Staff can read the line (guests' closed answer is tested in queue_flow/jobs.test.sql).
select tests.act_as('staff');
select is((select count(*)::int from app.queues where kind = 'jobs' and location_id = tests.id('loc_jobs')), 1,
  'staff can see the jobs line');
select tests.as_postgres();

select * from finish();
rollback;
