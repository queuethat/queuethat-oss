-- #172 (audit B-1): a template that needs more lines than the plan's queue limit is refused as a
-- whole, with the limit in DETAIL so the wizard can say it; nothing is half-made, and a retry that
-- fits (the same idempotency key) succeeds. Another org's limit is its own.
begin;
\ir ../helpers/_setup.psql
select plan(7);

select tests.create_world();
select tests.as_postgres();
insert into app.locations (id, org_id, name, slug, tz)
values (tests.new_id('loc_new'), tests.id('org_a'), 'New place', 'new-place-a', 'America/New_York');
insert into app.template_catalog (key, version, payload, tier, mode, health_tagged) values ('test_barber', 1, $j${
  "key": "test_barber", "version": 1,
  "name": {"en": "Barber"}, "description": {"en": "Barbers"},
  "booking": {"slot_minutes": 15, "buffer_after_minutes": 5, "min_notice_minutes": 0, "max_days_ahead": 60},
  "providers": {"noun": {"en": "barber"}, "default_count": 2, "pool": true},
  "queues": [{"name": {"en": "Chairs"}, "prefix": "C", "show_eta": true,
              "services": [{"name": {"en": "Haircut"}, "minutes": 30}]}],
  "resources": [], "form": null
}$j$::jsonb, 1, 'both', false);
-- The plan allows 2 queues at one location.
update app.entitlement_defaults set value = '2' where key = 'limit.queues';
create table tests.detail (d text);
grant all on tests.detail to authenticated;

select tests.new_id('key_1');
select tests.act_as('admin');
select throws_ok(
  $$select api.apply_industry_template(tests.id('loc_new'), 'test_barber', tests.id('key_1'), array['Sam', 'Alex'], true)$$,
  'P0001', 'plan_limit_reached', 'two barbers plus the shared line need 3 lines: refused as plan_limit_reached');
do $$
declare v_d text;
begin
  perform api.apply_industry_template(tests.id('loc_new'), 'test_barber', tests.id('key_1'), array['Sam', 'Alex'], true);
exception when others then
  get stacked diagnostics v_d = pg_exception_detail;
  insert into tests.detail values (v_d);
end $$;
select is((select d from tests.detail), '2', 'the refusal carries the limit (2) in DETAIL');
select is((select count(*) from app.queues where location_id = tests.id('loc_new')), 0::bigint, 'nothing was half-made');

-- The wizard caps the count to fit: one barber plus the shared line is 2 lines, and the same key works.
select is(api.apply_industry_template(tests.id('loc_new'), 'test_barber', tests.id('key_1'), array['Sam'], true),
  row('test_barber', 2, 1, 0)::api.template_result, 'one barber plus the shared line fits a limit of 2');
select is((select count(*) from app.queues where location_id = tests.id('loc_new') and archived_at is null), 2::bigint,
  'two active lines now');

-- Without the shared line two barbers fit.
select tests.as_postgres();
insert into app.locations (id, org_id, name, slug, tz)
values (tests.new_id('loc_new2'), tests.id('org_a'), 'Second place', 'second-place-a', 'America/New_York');
select tests.new_id('key_2');
select tests.act_as('admin');
select lives_ok(
  $$select api.apply_industry_template(tests.id('loc_new2'), 'test_barber', tests.id('key_2'), array['Sam', 'Alex'], false)$$,
  'two barbers and no shared line fit a limit of 2');

-- Cross-tenant: org B's admin cannot apply a template to org A's location, limit or not.
select tests.act_as('other_owner');
select throws_ok(
  $$select api.apply_industry_template(tests.id('loc_new'), 'test_barber', gen_random_uuid(), array['X'], false)$$,
  'P0001', 'not_found', 'another org cannot apply a template to this location');

select * from finish();
rollback;
