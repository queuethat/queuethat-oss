-- Back in the setup wizard edits the business it already made: an owner or admin may rename their
-- organization (column grant on top of the organizations_update policy). Staff and other orgs may not.
begin;
\ir ../helpers/_setup.psql
select plan(6);
select tests.create_world();

select tests.act_as('owner');
select lives_ok($$update app.organizations set name = 'Renamed Co' where id = tests.id('org_a')$$, 'an owner can rename the business');
select is((select name from app.organizations where id = tests.id('org_a')), 'Renamed Co', 'and it sticks');
select throws_ok($$update app.organizations set name = '   ' where id = tests.id('org_a')$$, '23514', null, 'a blank name is refused');
select tests.act_as('staff');
select is((select count(*) from (select 1 from app.organizations where id = tests.id('org_a')) x), 1::bigint, 'staff can read it');
with u as (update app.organizations set name = 'Hacked' where id = tests.id('org_a') returning 1)
select is((select count(*) from u), 0::bigint, 'but staff cannot rename it');
select tests.act_as('other_owner');
with u as (update app.organizations set name = 'Hacked' where id = tests.id('org_a') returning 1)
select is((select count(*) from u), 0::bigint, 'another org''s owner cannot rename it');

select * from finish();
rollback;
