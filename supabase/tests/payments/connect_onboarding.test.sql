-- Connect S3a (#331): connecting an account, the extension hook, and the currency rule.
begin;
\ir ../helpers/_setup.psql
select plan(23);
select tests.create_world();

select tests.act_as('owner');
select ok(length(api.begin_payment_connect(tests.id('org_a'))) = 48, 'an owner gets a one-time state');
select tests.act_as('staff');
select throws_ok($$ select api.begin_payment_connect(tests.id('org_a')) $$, '42501', null, 'staff cannot start it');
select tests.act_as('other_owner');
select throws_ok($$ select api.begin_payment_connect(tests.id('org_a')) $$, 'P0001', 'not_found', 'another org''s owner gets not_found');
select tests.as_anon();
select throws_ok($$ select api.begin_payment_connect(tests.id('org_a')) $$, '42501', null, 'anon cannot call it');

-- the state is spent once, by the same user, with the same rules as begin
select tests.as_postgres();
delete from app.payment_connect_states;
select tests.act_as('owner');
create temp table st as select api.begin_payment_connect(tests.id('org_a')) as s;
grant all on st to public;
select tests.act_as('other_owner');
select throws_ok($$ select api.consume_payment_connect_state((select s from st)) $$, 'P0001', 'not_found', 'another user cannot spend it');
select tests.act_as('owner');
select is(api.consume_payment_connect_state((select s from st)), tests.id('org_a'), 'the owner spends it for their org');
select throws_ok($$ select api.consume_payment_connect_state((select s from st)) $$, 'P0001', 'not_found', 'and only once');
select tests.as_postgres();
insert into app.payment_connect_states (state_hash, org_id, user_id, expires_at)
select extensions.digest('st-old', 'sha256'), tests.id('org_a'), user_id, now() - interval '1 minute'
from app.memberships where org_id = tests.id('org_a') and role = 'owner' limit 1;
select tests.act_as('owner');
select throws_ok($$ select api.consume_payment_connect_state('st-old') $$, 'P0001', 'not_found', 'an expired state is refused');
select tests.act_as('staff');
select throws_ok($$ select api.payment_account_to_disconnect(tests.id('org_a')) $$, '42501', null, 'staff cannot ask for the account to disconnect');
select tests.act_as('owner');
select is(api.payment_account_to_disconnect(tests.id('org_a')), null, 'an owner gets null while nothing is connected');

-- saving
select tests.as_service();
select lives_ok($$ select api.save_payment_account(tests.id('org_a'), 'acct_1OrgAaaaaaaa', true, 'cad') $$, 'the account is saved');
select tests.as_postgres();
select is((select enabled and stripe_account = 'acct_1OrgAaaaaaaa' and config ->> 'currency' = 'cad' from app.provider_settings
  where org_id = tests.id('org_a') and channel = 'payments'), true, 'payments are on for that account and currency');
select tests.as_service();
select throws_ok($$ select api.save_payment_account(tests.id('org_b'), 'acct_1OrgAaaaaaaa', true, 'cad') $$, 'P0001', 'account_in_use', 'one org per account');
select throws_ok($$ select api.save_payment_account(tests.id('org_b'), 'nope', true, 'cad') $$, 'P0001', 'invalid_input', 'a malformed account is refused');

-- an account that cannot take charges leaves payments off, a refresh turns them on
select api.save_payment_account(tests.id('org_b'), 'acct_1OrgBbbbbbbb', false, 'eur');
select tests.as_postgres();
select is((select enabled from app.provider_settings where org_id = tests.id('org_b') and channel = 'payments'), false, 'charges not enabled: payments stay off');
select tests.as_service();
select is(api.refresh_payment_account('acct_1OrgBbbbbbbb', true, 'eur'), 1, 'account.updated refreshes it');
select tests.as_postgres();
select is((select enabled from app.provider_settings where org_id = tests.id('org_b') and channel = 'payments'), true, 'and payments turn on');

-- a revoked connection stays off however late an account.updated arrives
select tests.as_service();
select is(api.disconnect_payment_account('acct_1OrgBbbbbbbb'), 1, 'revoking access switches it off');
select is(api.refresh_payment_account('acct_1OrgBbbbbbbb', true, 'eur'), 0, 'and a late account.updated does not turn it back on');

-- currency rule
select throws_ok($$ insert into app.payment_policies (org_id, service_id, mode, amount_minor, currency)
  values (tests.id('org_a'), tests.id('service_a2'), 'deposit', 500, 'usd') $$, 'P0001', 'currency_mismatch', 'a policy in another currency is refused');
select lives_ok($$ insert into app.payment_policies (org_id, service_id, mode, amount_minor, currency)
  values (tests.id('org_a'), tests.id('service_a2'), 'deposit', 500, 'cad') $$, 'the account''s currency is accepted');

select function_returns('private', 'ext_payment_connect_refusal', array['uuid'], 'text', 'the hook returns text (null = allow)');

-- the extension hook can refuse
select tests.as_postgres();
create or replace function private.ext_payment_connect_refusal(p_org_id uuid) returns text
language sql stable set search_path = '' as $$ select case when p_org_id = tests.id('org_a') then 'plan_required' end $$;
select tests.as_service();
select throws_ok($$ select api.save_payment_account(tests.id('org_a'), 'acct_1OrgAaaaaaaa', true, 'cad') $$, 'P0001', 'plan_required', 'the hook can refuse connecting');

select * from finish();
rollback;
