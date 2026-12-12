-- Connect S2 (#330): events from a connected account only reach payments created on that account.
begin;
\ir ../helpers/_setup.psql
select plan(14);
select tests.create_world();

select tests.as_postgres();
update app.provider_settings set stripe_account = 'acct_1OrgAaaaaaaa' where org_id = tests.id('org_a') and channel = 'payments';
insert into app.provider_settings (org_id, channel, provider, mode, enabled, verified_at, stripe_account)
values (tests.id('org_b'), 'payments', 'stripe', 'own', true, now(), 'acct_1OrgBbbbbbbb');
insert into app.payments (id, org_id, location_id, visit_id, provider, intent_id, kind, status, amount_minor, currency, idempotency_key)
values (tests.new_id('pay_ca'), tests.id('org_a'), tests.id('loc_a'), tests.id('visit_a'), 'stripe', 'pi_conn_a', 'deposit', 'requires_action', 500, 'usd', 'k-ca');
insert into app.payments (id, org_id, location_id, provider, intent_id, kind, status, amount_minor, currency, idempotency_key)
values (tests.new_id('pay_cb'), tests.id('org_b'), tests.id('loc_b'), 'stripe', 'pi_conn_b', 'deposit', 'requires_action', 700, 'usd', 'k-cb');
select is((select stripe_account from app.payments where id = tests.id('pay_cb')), 'acct_1OrgBbbbbbbb', 'fixture: org B payment is on B''s account');

select throws_ok($$ insert into app.provider_settings (org_id, channel, provider, mode, stripe_account)
  values (tests.id('org_a'), 'sms', 'twilio', 'own', 'acct_1OrgBbbbbbbb') $$, '23505', null, 'one org per connected account');

select tests.as_service();
select is(api.apply_connect_event('acct_1OrgAaaaaaaa', 'succeeded', 'pi_conn_a', null, null, null, null), 'applied', 'the owning account''s event applies');
select is(api.apply_connect_event('acct_1OrgAaaaaaaa', 'succeeded', 'pi_conn_a', null, null, null, null), 'ignored', 'a replay changes nothing');
select is(api.apply_connect_event('acct_1OrgAaaaaaaa', 'succeeded', 'pi_conn_b', null, null, null, null), 'unknown_intent',
  'cross-tenant: account A cannot touch org B''s intent');
select is(api.apply_connect_event('acct_1Nobody0000', 'succeeded', 'pi_conn_b', null, null, null, null), 'unknown_intent', 'an unknown account is not found');
select throws_ok($$ select api.apply_connect_event('sk_live_x', 'succeeded', 'pi_conn_a', null, null, null, null) $$, 'P0001', 'invalid_input', 'a malformed account is refused');
select tests.as_postgres();
select is((select status from app.payments where id = tests.id('pay_ca')), 'succeeded', 'the payment moved');
select is((select status from app.payments where id = tests.id('pay_cb')), 'requires_action', 'org B''s payment did not');

select tests.as_service();
select is(api.record_payment_dispute('acct_1OrgAaaaaaaa', 'dp_1', 'pi_conn_a', 500, 'fraudulent', 'needs_response'), 'recorded', 'a dispute is recorded');
select is(api.record_payment_dispute('acct_1OrgAaaaaaaa', 'dp_1', 'pi_conn_a', 500, 'fraudulent', 'needs_response'), 'duplicate', 'once');
select is(api.record_payment_dispute('acct_1OrgAaaaaaaa', 'dp_2', 'pi_conn_b', 700, 'fraudulent', 'needs_response'), 'unknown_intent', 'not for another org''s payment');

select is(api.disconnect_payment_account('acct_1OrgAaaaaaaa'), 1, 'revoking access switches that org off');
select is(api.disconnect_payment_account('acct_1OrgAaaaaaaa'), 0, 'and repeating changes nothing');

select * from finish();
rollback;
