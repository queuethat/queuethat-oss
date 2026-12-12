-- #282 (ADR 0014): a member's outside busy time (app.staff_busy) takes their slots off the booking
-- page and out of booking, per org, without touching anyone else's.
begin;
\ir ../helpers/_setup.psql
select plan(14);
select tests.create_world();
update app.payment_policies set mode = 'none';

delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.availability_rules;
insert into app.business_hours (org_id, location_id, weekday, opens, closes)
values (tests.id('org_a'), tests.id('loc_a'), 1, '09:00', '12:00');

select tests.create_user('ada');
select tests.create_user('ben');
insert into app.memberships (org_id, user_id, role, location_ids) values
  (tests.id('org_a'), tests.id('ada'), 'staff', null), (tests.id('org_a'), tests.id('ben'), 'staff', null),
  (tests.id('org_b'), tests.id('ada'), 'staff', null);

insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind, provider_user_id) values
  (tests.new_id('line_ada'), tests.id('org_a'), tests.id('loc_a'), 'Dr Ada', 'D', 'provider', tests.id('ada')),
  (tests.new_id('line_open'), tests.id('org_a'), tests.id('loc_a'), 'Whoever', 'W', 'provider', null);
insert into app.services (id, org_id, location_id, name, expected_minutes) values
  (tests.new_id('svc_ada'), tests.id('org_a'), tests.id('loc_a'), 'Checkup', 30),
  (tests.new_id('svc_open'), tests.id('org_a'), tests.id('loc_a'), 'Checkup', 30);
insert into app.queue_services (org_id, location_id, queue_id, service_id) values
  (tests.id('org_a'), tests.id('loc_a'), tests.id('line_ada'), tests.id('svc_ada')),
  (tests.id('org_a'), tests.id('loc_a'), tests.id('line_open'), tests.id('svc_open'));
insert into app.booking_policies (org_id, service_id, bookable, slot_minutes, slot_offset_minutes, min_notice_minutes)
select tests.id('org_a'), tests.id(k), true, 30, 0, 60 from unnest(array['svc_ada', 'svc_open']) k;
insert into app.availability_rules (org_id, location_id, staff_user_id, weekday, starts, ends) values
  (tests.id('org_a'), tests.id('loc_a'), tests.id('ada'), 1, '09:00', '12:00'),
  (tests.id('org_a'), tests.id('loc_a'), tests.id('ben'), 1, '09:00', '12:00');

-- next week's Monday 09:00 at loc_a
create temp table ctx as
select (select slug from app.locations where id = tests.id('loc_a')) as slug,
       ((current_date + 7 + ((1 - extract(dow from current_date)::int + 7) % 7) + time '09:00')
         at time zone (select tz from app.locations where id = tests.id('loc_a'))) as slot;
grant select on ctx to public;
create function tests.slots(p_service text) returns setof private.slot_candidate language sql as $$
  select * from private.slot_candidates(tests.id(p_service), ((select slot from ctx) at time zone 'UTC')::date - 1,
                                        ((select slot from ctx) at time zone 'UTC')::date + 1)
$$;
grant execute on function tests.slots(text) to public;
create function tests.busy(p_user text, p_org text, p_source text, p_from_min int, p_to_min int) returns int
language sql as $$
  select private.replace_staff_busy(tests.id(p_org), tests.id(p_user), tests.id(p_source),
    array[tstzrange((select slot from ctx) + p_from_min * interval '1 minute', (select slot from ctx) + p_to_min * interval '1 minute')])
$$;
select tests.new_id('src_ada');
select tests.new_id('src_ada_b');

select is((select array(select unnest(free_staff) order by 1) from tests.slots('svc_open') where slot_start = (select slot from ctx)),
  array(select unnest(array[tests.id('ada'), tests.id('ben')]) order by 1), 'before: Ada and Ben can both take 09:00');

-- Ada is busy 08:45-09:15 in org A: overlaps 09:00, not 09:30.
select is(tests.busy('ada', 'org_a', 'src_ada', -15, 15), 1, 'replace_staff_busy stores one range');
select is((select free_staff from tests.slots('svc_open') where slot_start = (select slot from ctx)),
  array[tests.id('ben')], 'AC1: Ada drops out of the busy slot; Ben still takes it');
select is((select count(*)::int from tests.slots('svc_ada') where slot_start = (select slot from ctx)), 0,
  'AC1: on Ada''s own line the busy slot is gone');
select is((select count(*)::int from tests.slots('svc_ada') where slot_start = (select slot from ctx) + interval '30 minutes'), 1,
  'the next slot, after the busy range ends, stays');

-- Booking checks the same candidates.
select throws_ok(format($$ select api.book_appointment(%L, %L, %L, 'Bob', '+15551230002', null, 1, null, gen_random_uuid()) $$,
  (select slug from ctx), tests.id('svc_ada'), (select slot from ctx)), 'P0001', 'slot_unavailable',
  'booking a slot that became busy is refused');

-- On a provider line without availability windows, busy time still hides the slot.
delete from app.availability_rules;
select is((select count(*)::int from tests.slots('svc_ada') where slot_start = (select slot from ctx)), 0,
  'provider line without windows: busy still hides the slot');
select is((select count(*)::int from tests.slots('svc_ada') where slot_start = (select slot from ctx) + interval '60 minutes'), 1,
  'provider line without windows: free slots stay');
insert into app.availability_rules (org_id, location_id, staff_user_id, weekday, starts, ends) values
  (tests.id('org_a'), tests.id('loc_a'), tests.id('ada'), 1, '09:00', '12:00'),
  (tests.id('org_a'), tests.id('loc_a'), tests.id('ben'), 1, '09:00', '12:00');

-- Replacing the source's set: an empty set clears it.
select is(private.replace_staff_busy(tests.id('org_a'), tests.id('ada'), tests.id('src_ada'), '{}'), 0, 'an empty set clears the source');
select is((select count(*)::int from tests.slots('svc_ada') where slot_start = (select slot from ctx)), 1, 'cleared: the slot is back');

-- Cross-tenant: Ada's busy time in org B blocks nothing in org A, and nobody else reads it.
select tests.busy('ada', 'org_b', 'src_ada_b', -15, 15);
select is((select count(*)::int from tests.slots('svc_ada') where slot_start = (select slot from ctx)), 1,
  'cross-tenant: busy time recorded in another org does not block this org');
select tests.busy('ada', 'org_a', 'src_ada', -15, 15);

select tests.as_user(tests.id('ada'));
select is((select count(*)::int from app.staff_busy), 2, 'a member reads their own busy ranges');
select tests.as_user(tests.id('ben'));
select is((select count(*)::int from app.staff_busy), 0, 'another member of the same org reads none');
select tests.as_postgres();

-- Leaving the org removes the member's busy time there.
delete from app.memberships where org_id = tests.id('org_b') and user_id = tests.id('ada');
select is((select count(*)::int from app.staff_busy where org_id = tests.id('org_b')), 0, 'leaving the org deletes its busy ranges');

select * from finish();
rollback;
