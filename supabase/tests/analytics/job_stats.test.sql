-- #274: jobs are reported on their own. api.job_stats counts them and averages drop-off to ready and ready
-- to pickup; api.outcome_rates leaves jobs lines out; managers only; another business's jobs are invisible.
begin;
\ir ../helpers/_setup.psql
select plan(11);
select tests.create_world();
delete from app.business_hours where location_id in (tests.id('loc_a'), tests.id('loc_b'));
delete from app.hours_exceptions where location_id in (tests.id('loc_a'), tests.id('loc_b'));

insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind) values
  (tests.new_id('jobs_a'), tests.id('org_a'), tests.id('loc_a'), 'Repairs', 'R', 'jobs'),
  (tests.new_id('jobs_b'), tests.id('org_b'), tests.id('loc_b'), 'Other repairs', 'R', 'jobs');
alter table app.visit_events disable trigger guard_visit_event;
select tests.new_id(k) from unnest(array['k1', 'k2', 'k3', 'k4', 'k5']) k;

create function tests.drop_off(p_queue text, p_name text, p_key text) returns uuid language plpgsql as $$
declare r api.join_result;
begin
  r := api.join_queue(tests.id(p_queue), null, p_name, '+14155550101', null, 1, 'en', tests.id(p_key));
  return (select v.id from app.staff_visits v where v.queue_id = tests.id(p_queue) and v.display_ticket = r.display_ticket
          order by v.joined_at desc limit 1);
end $$;
create function tests.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then return sqlerrm;
end $$;
create function tests.ver(p_visit uuid) returns int language sql as $$
  select version from app.visits where id = p_visit
$$;
create function tests.stat(p_loc text) returns api.job_summary language sql as $$
  select api.job_stats(tests.id(p_loc), current_date - 3, current_date + 3)
$$;
grant execute on function tests.err(text), tests.ver(uuid), tests.drop_off(text, text, text), tests.stat(text) to authenticated, anon, service_role;

select tests.act_as('staff');
select tests.drop_off('jobs_a', 'J1', 'k1') as j1 \gset
select tests.drop_off('jobs_a', 'J2', 'k2') as j2 \gset
select tests.drop_off('jobs_a', 'J3', 'k3') as j3 \gset
select tests.as_postgres();
-- J2 was dropped off 2 hours ago.
-- J1 was dropped off 10 hours ago, made ready 4 hours ago, picked up 1 hour ago; J2 is ready, J3 only dropped off.
update app.visits set joined_at = now() - interval '10 hours' where id = :'j1';
update app.visits set joined_at = now() - interval '2 hours' where id = :'j2';
select tests.act_as('staff');
select api.transition_visit(:'j1', 'ready', tests.ver(:'j1'), tests.id('k4'));
select tests.as_postgres();
update app.visit_events set occurred_at = now() - interval '4 hours' where visit_id = :'j1' and to_status = 'ready';
select tests.act_as('staff');
select api.transition_visit(:'j1', 'pickup', tests.ver(:'j1'), tests.id('k5'));
select tests.as_postgres();
update app.visit_events set occurred_at = now() - interval '1 hour' where visit_id = :'j1' and to_status = 'served';
select tests.act_as('staff');
select api.transition_visit(:'j2', 'ready', tests.ver(:'j2'), gen_random_uuid());

select tests.act_as('staff');
select is(tests.err($$ select api.job_stats(tests.id('loc_a'), current_date - 3, current_date + 3) $$), 'permission_denied',
  'staff cannot read job reports');
select tests.act_as('manager');
select is((select (tests.stat('loc_a')).dropped_off), 3, 'three jobs were dropped off');
select is((select (tests.stat('loc_a')).made_ready), 2, 'two were made ready');
select is((select (tests.stat('loc_a')).picked_up), 1, 'one was picked up');
select is((select (tests.stat('loc_a')).avg_hours_to_ready), 4.0::numeric, 'the average drop-off to ready is over the ready jobs (J1 6 hours, J2 2 hours)');
select is((select (tests.stat('loc_a')).avg_hours_ready_to_pickup), 3.0::numeric, 'J1 waited 3 hours for pickup');

select is((select coalesce(sum(left_waiting), 0)::int from api.outcome_rates(tests.id('loc_a'), current_date - 3, current_date + 3, 'day')), 0,
  'a jobs line is in no outcome rate');
select is((select (select count(*)::int from app.visits where called_at is not null or serving_at is not null)
           from (select 1) x), 0, 'jobs have no call or serving time, so no wait or service average sees them');

-- Another business.
select is(tests.err($$ select api.job_stats(tests.id('loc_b'), current_date - 3, current_date + 3) $$), 'not_found',
  'org A cannot read org B''s job report');
select tests.act_as('other_owner');
select is((select (tests.stat('loc_b')).dropped_off), 0, 'org B sees none of org A''s jobs');
select tests.act_as('anon');
select is(tests.err($$ select api.job_stats(tests.id('loc_a'), current_date - 3, current_date + 3) $$), 'permission denied for function job_stats',
  'anon cannot call it');

select * from finish();
rollback;
