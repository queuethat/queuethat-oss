-- #177 (audit S-3): api.get_call_order lists the waiting line in the order api.call_next uses, and
-- api.get_day_hours gives today's opening span for the console timeline (X-8).
begin;
\ir ../helpers/_setup.psql
select plan(13);
select tests.create_world();

insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind) values
  (tests.new_id('pool'), tests.id('org_a'), tests.id('loc_a'), 'Anyone', 'P', 'pool');
insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind, pulls_from) values
  (tests.new_id('line_ada'), tests.id('org_a'), tests.id('loc_a'), 'Ada', 'D', 'provider', tests.id('pool'));
-- The pool guest arrives first, Ada's own guests after: Call next on Ada's line still takes her own first.
select tests.new_visit('p1', 'pool', 'Pool one');
select tests.new_visit('a1', 'line_ada', 'Ada one');
select tests.new_visit('a2', 'line_ada', 'Ada two');
select tests.new_id(k) from unnest(array['ck1', 'ck2', 'ck3', 'ck4']) k;
create table tests.order_rows (name text, visit_id uuid, rank int);
grant all on tests.order_rows to authenticated;

select tests.act_as('staff');
insert into tests.order_rows select 'ada', visit_id, rank from api.get_call_order(tests.id('line_ada'), null);
select tests.as_postgres();
select is((select array_agg(visit_id order by rank) from tests.order_rows where name = 'ada'),
  array[tests.id('a1'), tests.id('a2'), tests.id('p1')],
  'S-3: own line first by position, then the pool, although the pool guest arrived first');
select is((select array_agg(rank order by rank) from tests.order_rows where name = 'ada'), array[1, 2, 3],
  'ranks run 1, 2, 3');

-- The row ranked 1 is exactly who Call next takes.
select tests.act_as('staff');
select is((api.call_next(tests.id('line_ada'), null, tests.id('ck1'))).id, tests.id('a1'),
  'rank 1 is the guest Call next takes');
select is((api.call_next(tests.id('line_ada'), null, tests.id('ck2'))).id, tests.id('a2'), 'then rank 2');
select is((api.call_next(tests.id('line_ada'), null, tests.id('ck3'))).id, tests.id('p1'),
  'and with her own line empty, the pool guest');
select is(api.call_next(tests.id('line_ada'), null, tests.id('ck4')), null, 'then nobody');
select is((select count(*)::int from api.get_call_order(tests.id('line_ada'), null)), 0,
  'called guests are no longer in the order');

-- A guest assigned to a counter goes ahead of position for that counter, and is left out for another.
select tests.as_postgres();
select tests.new_visit('b1', 'queue_a', 'First');
select tests.new_visit('b2', 'queue_a', 'Second');
update app.visits set assigned_counter_id = tests.id('counter_pair') where id = tests.id('b2');
select tests.act_as('staff');
select is((select array_agg(visit_id order by rank) from api.get_call_order(tests.id('queue_a'), tests.id('counter_pair'))
           where visit_id in (tests.id('b1'), tests.id('b2'))),
  array[tests.id('b2'), tests.id('b1')], 'a guest assigned to this counter is ranked first for it');
select is((select array_agg(visit_id) from api.get_call_order(tests.id('queue_a'), tests.id('counter_a'))
           where visit_id in (tests.id('b1'), tests.id('b2'))),
  array[tests.id('b1')], 'and left out for another counter, as Call next would skip it');

-- Cross tenant: another org's owner cannot read it.
select tests.act_as('other_owner');
select throws_ok($$ select * from api.get_call_order(tests.id('line_ada'), null) $$, 'not_found',
  'cross-tenant: another org gets not_found');
select tests.as_anon();
select throws_ok($$ select * from api.get_call_order(tests.id('line_ada'), null) $$, '42501', null,
  'anon cannot call it');

-- X-8: today's opening span.
select tests.as_postgres();
delete from app.business_hours where location_id = tests.id('loc_a');
delete from app.hours_exceptions where location_id = tests.id('loc_a');
insert into app.business_hours (org_id, location_id, weekday, opens, closes)
select tests.id('org_a'), tests.id('loc_a'), d, '10:00', '16:30' from generate_series(0, 6) d;
select tests.act_as('staff');
select results_eq($$ select opens_minute, closes_minute from api.get_day_hours(tests.id('loc_a')) $$,
  $$ values (600, 990) $$, 'X-8: today''s span in minutes after local midnight');
select tests.as_postgres();
insert into app.hours_exceptions (org_id, location_id, date, closed)
values (tests.id('org_a'), tests.id('loc_a'), (now() at time zone private.zone('America/New_York'))::date, true);
select tests.act_as('staff');
select is((select count(*)::int from api.get_day_hours(tests.id('loc_a'))), 0, 'closed all day: no span');

select * from finish();
rollback;
