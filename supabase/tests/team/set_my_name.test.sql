-- #178: a member sets their own display name; others and outsiders cannot.
begin;
\ir ../helpers/_setup.psql
select plan(8);
select tests.create_world();

select tests.act_as('staff');
select lives_ok($$ select api.set_my_name(tests.id('org_a'), '  Ben Staff ') $$, 'staff sets their own name');
select tests.as_postgres();
select is((select display_name from app.memberships where user_id = tests.id('staff') and org_id = tests.id('org_a')), 'Ben Staff', 'the name is trimmed and stored');
select is((select display_name from app.memberships where user_id = tests.id('admin') and org_id = tests.id('org_a')) is distinct from 'Ben Staff', true, 'a colleague''s name is untouched');

select tests.act_as('staff');
select throws_ok($$ select api.set_my_name(tests.id('org_a'), '   ') $$, 'P0001', 'invalid_input', 'a blank name is invalid_input');
select throws_ok($$ select api.set_my_name(tests.id('org_a'), repeat('x', 81)) $$, 'P0001', 'invalid_input', 'an 81-character name is invalid_input');
select throws_ok($$ select api.set_my_name(tests.id('org_b'), 'Ben') $$, 'P0001', 'not_a_member', 'another org is not_a_member (cross-tenant)');

select tests.act_as('anon');
select throws_ok($$ select api.set_my_name(tests.id('org_a'), 'Eve') $$, '42501', null, 'anon cannot call it');
select tests.as_postgres();
select is((select display_name from app.memberships where user_id = tests.id('staff') and org_id = tests.id('org_a')), 'Ben Staff', 'nothing changed after the refusals');
select * from finish();
rollback;
