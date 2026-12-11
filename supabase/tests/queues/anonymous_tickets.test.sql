-- #278: anonymous (number-only) tickets. A queue with anonymous_tickets keeps no guest name on any
-- visit, whatever the entry point sends; other queues are unchanged; only managers of the org set it.
begin;
\ir ../helpers/_setup.psql
select plan(21);
select tests.create_world();
delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');

insert into app.queues (id, org_id, location_id, name, ticket_prefix, anonymous_tickets) values
  (tests.new_id('anon_q'), tests.id('org_a'), tests.id('loc_a'), 'Licences', 'L', true);
select tests.new_id(k) from unnest(array['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7', 'k8', 'k9', 'k10']) k;
create table tests.tokens (key text primary key, token text);
grant all on tests.tokens to anon, authenticated, service_role;
create function tests.err(p_sql text) returns text language plpgsql as $$
begin
  execute p_sql;
  return 'ok';
exception when others then
  declare d text;
  begin
    get stacked diagnostics d = pg_exception_detail;
    return sqlerrm || coalesce(' ' || nullif(d, ''), '');
  end;
end $$;
grant execute on function tests.err(text) to anon, authenticated, service_role;

create function tests.join_as(p_queue text, p_key text, p_name text, p_phone text default null) returns text
language sql as $$
  select (api.join_queue(p_queue_id => tests.id(p_queue), p_service_id => null, p_name => p_name,
    p_phone_e164 => p_phone, p_email => null, p_party_size => 1, p_locale => null,
    p_idempotency_key => tests.id(p_key))).display_ticket
$$;
grant execute on function tests.join_as(text, text, text, text) to anon, authenticated, service_role;
create function tests.name_of(p_key text) returns text language sql as $$
  select guest_name from app.visits where idempotency_key = tests.id(p_key)
$$;

-- Every entry point: online, kiosk, staff add.
select tests.as_service();
select tests.join_as('anon_q', 'k1', 'Pat', '+12025550101');
select tests.act_as('kiosk');
select tests.join_as('anon_q', 'k2', 'Kim');
select tests.act_as('staff');
select (api.staff_add_visit(tests.id('anon_q'), null, 'Lee', null, 1, tests.id('k3'))).id;
select tests.as_postgres();

select is(tests.name_of('k1'), null, 'an online join to an anonymous queue stores no name');
select is(tests.name_of('k2'), null, 'a kiosk join stores no name');
select is(tests.name_of('k3'), null, 'a staff add stores no name');
select is((select guest_phone_e164 from app.visits where idempotency_key = tests.id('k1')), '+12025550101',
  'the optional phone is kept for alerts');
select matches((select display_ticket from app.visits where idempotency_key = tests.id('k1')), '^L[0-9]{3}$',
  'the guest still gets a numbered ticket');
select is((select count(*)::int from app.visit_events e join app.visits v on v.id = e.visit_id
           where v.queue_id = tests.id('anon_q') and e.payload::text ~ '(Pat|Kim|Lee)'), 0,
  'no event payload carries the dropped name');

-- A staff add with a phone writes no name to the org's guest record either.
select tests.act_as('staff');
select (api.staff_add_visit(tests.id('anon_q'), null, 'Lee Secret', '+12025550177', 1, tests.id('k8'))).id;
select tests.as_postgres();
select is((select g.first_name from app.guests g join app.visits v on v.guest_id = g.id
           where v.idempotency_key = tests.id('k8')), null, 'a staff add stores no name on the guest record');
select isnt((select guest_id from app.visits where idempotency_key = tests.id('k8')), null,
  'while still linking the guest by phone');

-- Companions are names too: refused from the guest's page and the staff sheet.
select tests.as_service();
insert into tests.tokens select 'k9', (api.join_queue(p_queue_id => tests.id('anon_q'), p_service_id => null,
  p_name => null, p_phone_e164 => null, p_email => null, p_party_size => 1, p_locale => null,
  p_idempotency_key => tests.id('k9'))).token;
select is(tests.err(format($$ select api.guest_add_companion(%L, 'Kid', gen_random_uuid()) $$,
  (select token from tests.tokens where key = 'k9'))), 'invalid_input number_only',
  'a guest cannot add a companion name to a number-only ticket');
select tests.as_postgres();
create temp table party as select id, version from app.visits where idempotency_key = tests.id('k9');
grant select on party to authenticated;
select tests.act_as('staff');
select is(tests.err($$ select api.staff_set_companions((select id from party), array['Kid'], (select version from party), gen_random_uuid()) $$),
  'invalid_input number_only', 'nor can staff');
select tests.as_postgres();

-- Other queues are unchanged.
select tests.as_service();
select tests.join_as('queue_a', 'k4', 'Sam');
select tests.as_postgres();
select is(tests.name_of('k4'), 'Sam', 'a queue without the setting keeps the name');

-- A transfer into an anonymous queue drops the name.
create temp table moving as select id, version from app.visits where idempotency_key = tests.id('k4');
grant select on moving to authenticated;
select tests.act_as('staff');
select (api.transfer_visit((select id from moving), tests.id('anon_q'), null, (select version from moving),
  tests.id('k5'))).queue_id;
select tests.as_postgres();
select is(tests.name_of('k4'), null, 'a visit moved into an anonymous queue loses its name');

-- A direct write cannot put a name back while the queue is anonymous.
select private.set_actor('system', null);
update app.visits set guest_name = 'Back' where idempotency_key = tests.id('k4');
select is(tests.name_of('k4'), null, 'setting a name on a visit in an anonymous queue is dropped');

-- The join page and kiosk learn the setting.
select is((select q.anonymous_tickets from unnest((api.get_location_public('test-location-a')).queues) q
           where q.id = tests.id('anon_q')), true, 'location_public marks the anonymous queue');
select is((select q.anonymous_tickets from unnest((api.get_location_public('test-location-a')).queues) q
           where q.id = tests.id('queue_a')), false, 'and not the others');

-- Turning it off applies to new tickets only.
update app.queues set anonymous_tickets = false where id = tests.id('anon_q');
select tests.as_service();
select tests.join_as('anon_q', 'k6', 'Ray');
select tests.as_postgres();
select is(tests.name_of('k6'), 'Ray', 'with the setting off the queue takes names again');
select is(tests.name_of('k1'), null, 'and earlier anonymous tickets stay nameless');

-- Who may change it: managers of the org only.
select tests.act_as('staff');
update app.queues set anonymous_tickets = true where id = tests.id('anon_q');
select tests.as_postgres();
select is((select anonymous_tickets from app.queues where id = tests.id('anon_q')), false,
  'staff cannot turn on anonymous tickets');
select tests.act_as('other_owner');
update app.queues set anonymous_tickets = true where id = tests.id('anon_q');
select tests.as_postgres();
select is((select anonymous_tickets from app.queues where id = tests.id('anon_q')), false,
  'cross-tenant: another org''s owner cannot change it');
select tests.act_as('manager');
update app.queues set anonymous_tickets = true where id = tests.id('anon_q');
select tests.as_postgres();
select is((select anonymous_tickets from app.queues where id = tests.id('anon_q')), true,
  'a manager of the location can');
select tests.act_as('other_owner');
select is((select count(*)::int from app.queues where id = tests.id('anon_q')), 0,
  'cross-tenant: another org cannot read the queue or its setting');

select * from finish();
rollback;
