-- #173: the one-off token in an appointment email reaches the visit its appointment became, so a guest who
-- arrives from the email can check in; it stops working when the appointment ends and never reaches another guest's visit.
begin;
\ir ../helpers/_setup.psql
select plan(11);
select tests.create_world();
update app.payment_policies set mode = 'none';
update app.locations set tz = case
  when extract(hour from now() at time zone 'UTC') = 12 then 'Etc/UTC'
  else 'Etc/GMT' || case when extract(hour from now() at time zone 'UTC') < 12 then '-' else '+' end
       || abs(12 - extract(hour from now() at time zone 'UTC'))::int
  end
 where id = tests.id('loc_a');

create function pg_temp.appt(p_name text, p_at timestamptz) returns uuid language plpgsql as $$
declare id uuid := gen_random_uuid();
begin
  perform private.set_actor('system', null, 'test', 'test');
  insert into app.appointments (id, org_id, location_id, service_id, queue_id, starts_at, ends_at, local_date,
                                guest_name, guest_email, source, idempotency_key, guest_token_hash)
  values (id, tests.id('org_a'), tests.id('loc_a'), tests.id('service_a'), tests.id('queue_a'), p_at,
          p_at + interval '20 minutes', (p_at at time zone (select l.tz from app.locations l where l.id = tests.id('loc_a')))::date, p_name, p_name || '@example.com',
          'guest', gen_random_uuid(), private.token_hash('tok-' || p_name));
  return id;
end $$;

select pg_temp.appt('ann', now() + interval '10 minutes');
select pg_temp.appt('bob', now() + interval '12 minutes');
create temp table manage as
  select (select split_part(private.mint_manage_path(a.id, gen_random_uuid()), '/', 3)
          from app.appointments a where a.guest_name = 'ann') as ann_token;
grant select on manage to public;
select tests.as_anon();

select is((api.get_visit_status((select ann_token from manage))).status::text, 'expected',
  'the manage token opens the status of its own appointment visit');
select is(('check_in' = any ((api.get_visit_status((select ann_token from manage))).guest_actions)), true,
  'and the database offers check_in on it');
select is((api.guest_act((select ann_token from manage), 'check_in', gen_random_uuid())).status::text, 'waiting',
  'checking in with the manage token puts the guest in the line');
select is((api.get_appointment('tok-ann')).status, 'checked_in', 'and the appointment shows checked in');
select throws_ok($$ select api.get_visit_status('not-a-token-at-all') $$, 'P0001', 'not_found', 'an unknown token is still not_found');

select tests.as_postgres();
update app.appointments set starts_at = now() - interval '2 hours', ends_at = now() - interval '1 hour', local_date = local_date
  where guest_name = 'ann';
select tests.as_anon();
select throws_ok($$ select api.get_visit_status((select ann_token from manage)) $$, 'P0001', 'not_found',
  'once the appointment has ended the manage token no longer opens its visit');
select is((api.get_visit_status('tok-ann')).status::text, 'waiting', 'the booking token still does');
select throws_ok($$ select api.guest_act((select ann_token from manage), 'check_in', gen_random_uuid()) $$, 'P0001', 'not_found',
  'nor does it act on it');

-- a guest's own cancel of an appointment cannot be undone from the status page
select tests.as_postgres();
select pg_temp.appt('cat', now() + interval '10 minutes');
select tests.as_anon();
select is((api.guest_cancel_appointment('tok-cat', gen_random_uuid())).status, 'cancelled', 'a guest cancels their appointment');
select throws_ok($$ select api.guest_act('tok-cat', 'undo_leave', gen_random_uuid()) $$, 'P0001', 'illegal_transition',
  'and cannot bring its visit back with undo');
select is('undo_leave' = any ((api.get_visit_status('tok-cat')).guest_actions), false, 'undo is not even offered');

select * from finish();
rollback;
