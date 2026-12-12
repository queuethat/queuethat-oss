-- #303: app.unservable_services lists active services nobody can serve under both lists.
begin;
\ir ../helpers/_setup.psql
select plan(13);
select tests.create_world();

-- A clean slate at location A: only the counters and services made here count.
delete from app.resource_skills where location_id = tests.id('loc_a');
delete from app.service_resources where location_id = tests.id('loc_a');
update app.counters set archived_at = now() where location_id = tests.id('loc_a');
insert into app.counters (id, org_id, location_id, label) values
  (tests.new_id('c1'), tests.id('org_a'), tests.id('loc_a'), 'Counter 1'),
  (tests.new_id('c2'), tests.id('org_a'), tests.id('loc_a'), 'Counter 2');
insert into app.counters (id, org_id, location_id, label, kind, member_user_id)
values (tests.new_id('sam'), tests.id('org_a'), tests.id('loc_a'), 'Sam', 'staff', tests.id('staff'));
insert into app.services (id, org_id, location_id, name) values
  (tests.new_id('rx'), tests.id('org_a'), tests.id('loc_a'), 'Prescriptions'),
  (tests.new_id('vax'), tests.id('org_a'), tests.id('loc_a'), 'Vaccines');

create function tests.flagged() returns text
language sql stable as $$
  select coalesce(string_agg(s.name, ',' order by s.name), '')
  from app.unservable_services u join app.services s on s.id = u.service_id
  where u.location_id = tests.id('loc_a') and s.id in (tests.id('rx'), tests.id('vax'))
$$;
create function tests.skill(p_res text, p_svc text) returns void
language sql as $$
  insert into app.resource_skills (org_id, location_id, counter_id, service_id)
  values (tests.id('org_a'), tests.id('loc_a'), tests.id(p_res), tests.id(p_svc))
$$;
create function tests.maps(p_svc text, p_res text) returns void
language sql as $$
  insert into app.service_resources (org_id, location_id, service_id, counter_id)
  values (tests.id('org_a'), tests.id('loc_a'), tests.id(p_svc), tests.id(p_res))
$$;

select tests.as_postgres();
-- AC1: no skills and no "who can serve" rows.
select is(tests.flagged(), '', 'AC1: nothing restricts anyone, nothing flagged');

-- AC2: Vaccines served only by Counter 2, and Counter 2 ticked for Prescriptions only.
select tests.maps('vax', 'c2');
select tests.skill('c2', 'rx');
select is(tests.flagged(), 'Vaccines', 'AC2: the service whose only server excludes it is flagged');
select is((select count(*)::int from app.unservable_services u where u.service_id = tests.id('rx')), 0,
  'AC2: Prescriptions is still served (Counter 1 has no skills)');

-- AC4: one more resource that serves it under both lists clears the flag.
select tests.maps('vax', 'c1');
select is(tests.flagged(), '', 'AC4: Counter 1 serves Vaccines under both lists');
-- Staff resources count for the person they belong to.
delete from app.service_resources where service_id = tests.id('vax') and counter_id = tests.id('c1');
select tests.maps('vax', 'sam');
select is(tests.flagged(), '', 'AC4: a staff resource serves it for its person');
select tests.skill('sam', 'rx');
select is(tests.flagged(), 'Vaccines', 'AC4: until the person''s skills leave it out too');
delete from app.resource_skills where counter_id = tests.id('sam');

-- AC3: every resource that could serve it is archived or inactive.
update app.counters set archived_at = now() where id = tests.id('sam');
select is(tests.flagged(), 'Vaccines', 'AC3: the mapped staff resource is archived');
update app.counters set archived_at = null where id = tests.id('sam');
select is(tests.flagged(), '', 'back when it is restored');
update app.counters set active = false where id = tests.id('sam');
select is(tests.flagged(), 'Vaccines', 'AC3: inactive counts the same');
update app.counters set active = true where id = tests.id('sam');

-- AC5: inactive services are never flagged.
update app.counters set archived_at = now() where id = tests.id('sam');
update app.services set active = false where id = tests.id('vax');
select is(tests.flagged(), '', 'AC5: an inactive service is never flagged');
update app.services set active = true where id = tests.id('vax');

-- Parity with Call next: a flagged service is one private.visit_eligible refuses everywhere.
select is(
  (select bool_or(private.visit_eligible(tests.id('vax'), null, null, r.id, null))
   from app.counters r where r.location_id = tests.id('loc_a') and r.active and r.archived_at is null),
  false, 'a flagged service is eligible at no resource');

-- AC7: another org sees nothing, the location's own staff see it.
select tests.act_as('other_owner');
select is((select count(*)::int from app.unservable_services), 0, 'AC7: another org reads nothing');
select tests.act_as('staff');
select is((select count(*)::int from app.unservable_services where service_id = tests.id('vax')), 1,
  'staff of the location read the flag');

select * from finish();
rollback;
