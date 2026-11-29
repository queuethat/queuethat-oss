-- #173 AC3: a paired kiosk checks a booked guest in by first name and the last four phone digits, and learns only the ticket.
begin;
\ir ../helpers/_setup.psql
select plan(15);
select tests.create_world();
update app.payment_policies set mode = 'none';
update app.locations set tz = case
  when extract(hour from now() at time zone 'UTC') = 12 then 'Etc/UTC'
  else 'Etc/GMT' || case when extract(hour from now() at time zone 'UTC') < 12 then '-' else '+' end
       || abs(12 - extract(hour from now() at time zone 'UTC'))::int
  end
 where id in (tests.id('loc_a'), tests.id('loc_b'));

-- a service and line at org B's location, for the cross-tenant case
insert into app.queues (id, org_id, location_id, name, ticket_prefix)
values (tests.new_id('queue_b'), tests.id('org_b'), tests.id('loc_b'), 'B line', 'B');
insert into app.services (id, org_id, location_id, name, expected_minutes)
values (tests.new_id('service_b'), tests.id('org_b'), tests.id('loc_b'), 'Cut', 20);
insert into app.queue_services (org_id, location_id, queue_id, service_id)
values (tests.id('org_b'), tests.id('loc_b'), tests.id('queue_b'), tests.id('service_b'));

create function pg_temp.appt(p_name text, p_phone text, p_at timestamptz, p_org text default 'a') returns uuid language plpgsql as $$
declare id uuid := gen_random_uuid();
begin
  perform private.set_actor('system', null, 'test', 'test');
  insert into app.appointments (id, org_id, location_id, service_id, queue_id, starts_at, ends_at, local_date,
                                guest_name, guest_phone_e164, source, idempotency_key, guest_token_hash)
  values (id, tests.id('org_' || p_org), tests.id('loc_' || p_org), tests.id('service_' || p_org), tests.id('queue_' || p_org),
          p_at, p_at + interval '20 minutes',
          (p_at at time zone (select l.tz from app.locations l where l.id = tests.id('loc_' || p_org)))::date,
          p_name, p_phone, 'guest', gen_random_uuid(), private.token_hash('tok-' || p_name));
  return id;
end $$;

select pg_temp.appt('Ann Lee', '+15551230001', now() + interval '10 minutes');
select pg_temp.appt('Bea Fox', '+15551230002', now() + interval '3 hours');
select pg_temp.appt('Cy Day', '+15551230003', now() + interval '10 minutes');
select pg_temp.appt('Cy Dow', '+15559990003', now() + interval '12 minutes');
select pg_temp.appt('Ann Ray', '+15559990001', now() + interval '10 minutes', 'b');

select tests.act_as('kiosk');
create temp table got as select * from api.kiosk_check_in(' ANN ', '0001', '00000000-0000-0000-0000-000000000001');
grant select on got to public;
select is((select status::text from got), 'waiting', 'the first name (any case) and the phone ending find the booking and check it in');
select is((select token from got), null, 'no token comes back');
select ok((select display_ticket from got) is not null, 'the ticket does');

select is((select display_ticket from api.kiosk_check_in('Ann', '0001', '00000000-0000-0000-0000-000000000002')), (select display_ticket from got),
  'asking again returns the same ticket');
select tests.as_postgres();
select is((select count(*)::int from app.visit_events e join app.appointments a on a.visit_id = e.visit_id
           where a.guest_name = 'Ann Lee' and e.type = 'check_in'), 1, 'and writes no second event');
select tests.act_as('kiosk');
select is((select (api.kiosk_check_in('Ann', '9999', gen_random_uuid())).display_ticket), null, 'the wrong digits find nobody');
select is((select (api.kiosk_check_in('Zed', '0001', gen_random_uuid())).display_ticket), null, 'the wrong name finds nobody');
select is((select (api.kiosk_check_in('Cy', '0003', gen_random_uuid())).display_ticket), null, 'two guests that fit the name and digits find nobody');
select throws_ok($$ select api.kiosk_check_in('Bea', '0002', gen_random_uuid()) $$, 'P0001', 'check_in_not_allowed',
  'before the window opens the kiosk refuses, as the guest page does');
select throws_ok($$ select api.kiosk_check_in('Ann', '12', gen_random_uuid()) $$, 'P0001', 'invalid_input', 'digits must be exactly four');

-- another location's booking is out of reach, and misses are counted
select is((select (api.kiosk_check_in('Ann', '9001', gen_random_uuid())).display_ticket), null, 'a booking at another business is not found');
select tests.as_postgres();
insert into private.kiosk_lookup_failures (device_id) select d.id from app.devices d, generate_series(1, 6) where d.kind = 'kiosk' limit 6;
select tests.act_as('kiosk');
select throws_ok($$ select api.kiosk_check_in('Ann', '4242', gen_random_uuid()) $$, 'P0001', 'rate_limited',
  'after ten misses this kiosk is rate limited');

select tests.as_postgres();
delete from private.kiosk_lookup_failures;
update app.organizations set status = 'suspended' where id = tests.id('org_a');
select tests.act_as('kiosk');
select throws_ok($$ select api.kiosk_check_in('Cy', '0003', gen_random_uuid()) $$, 'P0001', 'not_found', 'a kiosk of a suspended business is refused');
select tests.as_postgres();
update app.organizations set status = 'active' where id = tests.id('org_a');
select tests.act_as('staff');
select throws_ok($$ select api.kiosk_check_in('Ann', '0001', gen_random_uuid()) $$, 'P0001', 'not_found', 'only a kiosk may ask');
select tests.as_anon();
select throws_ok($$ select api.kiosk_check_in('Ann', '0001', gen_random_uuid()) $$, '42501', null, 'a guest cannot call it at all');

select * from finish();
rollback;
