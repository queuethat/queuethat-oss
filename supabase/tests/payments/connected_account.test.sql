-- Connect S1 (#329): a payment is stamped with the org's connected Stripe account, once, by the database.
begin;
\ir ../helpers/_setup.psql
select plan(11);
select tests.create_world();

select tests.as_postgres();
select is((select stripe_account from app.payments where id = tests.id('payment_a')), null,
  'no account configured: the payment uses the deployment''s own account (null)');

update app.provider_settings
  set config = jsonb_build_object('stripe_account', 'acct_1OrgAaaaaaaa')
  where org_id = tests.id('org_a') and channel = 'payments';
select is(private.org_payment_account(tests.id('org_a')), 'acct_1OrgAaaaaaaa', 'the setting names the account');
select is(private.org_payment_account(tests.id('org_b')), null, 'another org has none');

insert into app.payments (id, org_id, location_id, visit_id, provider, kind, amount_minor, currency, idempotency_key, stripe_account)
values (tests.new_id('pay_acct'), tests.id('org_a'), tests.id('loc_a'), tests.id('visit_a'), 'stripe', 'deposit', 700, 'usd', 'k-acct', 'acct_1Forged00000');
select is((select stripe_account from app.payments where id = tests.id('pay_acct')), 'acct_1OrgAaaaaaaa',
  'a supplied account is ignored; the org''s setting decides');

insert into app.payments (id, org_id, location_id, provider, kind, amount_minor, currency, idempotency_key)
values (tests.new_id('pay_b'), tests.id('org_b'), tests.id('loc_b'), 'stripe', 'deposit', 700, 'usd', 'k-b');
select is((select stripe_account from app.payments where id = tests.id('pay_b')), null,
  'cross-tenant: org B''s payment never takes org A''s account');

select throws_ok($$ update app.payments set stripe_account = 'acct_1Other00000' where id = tests.id('pay_acct') $$,
  'P0001', 'payment_account_immutable', 'the account cannot be changed');
select throws_ok($$ update app.payments set stripe_account = null where id = tests.id('pay_acct') $$,
  'P0001', 'payment_account_immutable', 'or cleared');
select lives_ok($$ update app.payments set status = 'succeeded' where id = tests.id('pay_acct') $$, 'other columns still update');

-- Reconnecting to another account does not move an existing payment.
update app.provider_settings set config = jsonb_build_object('stripe_account', 'acct_1OrgA2bbbbbb')
  where org_id = tests.id('org_a') and channel = 'payments';
select is((select stripe_account from app.payments where id = tests.id('pay_acct')), 'acct_1OrgAaaaaaaa',
  'a reconnect leaves the earlier payment on its account');

-- Switched off with an account still named: no new payment may fall back to the platform key.
update app.provider_settings set enabled = false where org_id = tests.id('org_a') and channel = 'payments';
select throws_ok($$ insert into app.payments (org_id, location_id, visit_id, provider, kind, amount_minor, currency, idempotency_key)
  values (tests.id('org_a'), tests.id('loc_a'), tests.id('visit_a'), 'stripe', 'deposit', 1, 'usd', 'k-off') $$,
  'P0001', 'payments_not_connected', 'a disconnected org cannot start a payment');

-- Guests and staff cannot call the helper.
select tests.act_as('staff');
select throws_ok($$ select private.org_payment_account(tests.id('org_a')) $$, '42501', null, 'staff cannot read it');

select * from finish();
rollback;
