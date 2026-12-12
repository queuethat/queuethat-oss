-- #324 (ADR 0015) stage 1: single sign-on connection, domains, state and the sign-in decision.
begin;
\ir ../helpers/_setup.psql
select plan(91);
select tests.create_world();
delete from app.sso_identities;
delete from app.sso_domains;
delete from app.sso_connections; -- the world's fixture rows
delete from app.sso_sessions;
create temp table st (k text primary key, v text);
grant all on st to public;

-- Settings and who may change them
select tests.as_user(tests.id('owner'));
select is(api.sso_settings(tests.id('org_a')) -> 'connection', 'null'::jsonb, 'settings: no connection yet');
select tests.act_as('admin');
select lives_ok(format($$ select api.sso_settings(%L) $$, tests.id('org_a')), 'an admin may read the settings');
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test', 'cid', 'sec', true, 'staff') $$, tests.id('org_a')),
  'P0001', 'forbidden_role', 'an admin cannot change them');
select tests.act_as('manager');
select throws_ok(format($$ select api.sso_settings(%L) $$, tests.id('org_a')), '42501', null, 'a manager cannot read them');
select tests.act_as('other_owner');
select throws_ok(format($$ select api.sso_settings(%L) $$, tests.id('org_a')), 'P0001', 'not_found', 'cross-tenant: org B cannot read org A''s settings');
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test', 'cid', 'sec', true, 'staff') $$, tests.id('org_a')),
  'P0001', 'not_found', 'cross-tenant: org B cannot save org A''s connection');
select throws_ok(format($$ select api.add_sso_domain(%L, 'a.example.test') $$, tests.id('org_a')),
  'P0001', 'not_found', 'cross-tenant: org B cannot claim a domain for org A');

-- Saving
select tests.act_as('owner');
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test', 'cid', null, true, 'staff') $$, tests.id('org_a')),
  'P0001', 'invalid_input', 'the first save needs a secret');
select throws_ok(format($$ select api.save_sso_connection(%L, 'http://idp.example.test', 'cid', 'sec', true, 'staff') $$, tests.id('org_a')),
  'P0001', 'invalid_input', 'a remote provider must be https');
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test/', 'cid', 'sec', true, 'staff') $$, tests.id('org_a')),
  'P0001', 'invalid_input', 'the issuer is stored exactly, without a trailing slash');
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test', 'cid', 'sec', true, 'owner') $$, tests.id('org_a')),
  'P0001', 'invalid_input', 'SSO can never grant owner');
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test', 'cid', 'sec', true, 'admin') $$, tests.id('org_a')),
  'P0001', 'invalid_input', 'SSO can never grant admin');
select is(api.save_sso_connection(tests.id('org_a'), 'https://idp.example.test', 'cid', 'secret-1', true, 'staff') #>> '{connection,has_secret}',
  'true', 'saving stores a secret');
select tests.as_postgres();
select is((select d.decrypted_secret from app.sso_connections c join vault.decrypted_secrets d on d.id = c.client_secret_id
           where c.org_id = tests.id('org_a')), 'secret-1', 'the secret is a Vault secret');
select tests.act_as('owner');
select ok(position('secret-1' in api.sso_settings(tests.id('org_a'))::text) = 0, 'the settings never contain the secret');
select throws_ok($$ select client_secret_id from app.sso_connections $$, '42501', null, 'clients cannot read the connection table');

-- Domains
select is(jsonb_array_length(api.add_sso_domain(tests.id('org_a'), ' @Test.Local ') -> 'domains'), 1, 'a domain is claimed (normalised)');
select is(jsonb_array_length(api.add_sso_domain(tests.id('org_a'), 'test.local') -> 'domains'), 1, 'claiming it again changes nothing');
select throws_ok(format($$ select api.add_sso_domain(%L, 'not a domain') $$, tests.id('org_a')), 'P0001', 'invalid_input', 'a bad domain is refused');
select is(api.sso_settings(tests.id('org_a')) #>> '{domains,0,txt_name}', '_queuethat-sso.test.local', 'the TXT record name is given');
select tests.as_service();
select is((select count(*)::int from api.sso_find('test.local', null)), 0, 'an unverified domain finds no connection');
select is(api.sso_verify_domain(tests.id('org_a'), 'test.local', array['queuethat-sso=wrong']), false, 'a wrong TXT record does not verify');
select ok(api.sso_verify_domain(tests.id('org_a'), 'test.local', array['queuethat-sso=' || (select verify_token from app.sso_domains where org_id = tests.id('org_a') and domain = 'test.local')]), 'the domain is marked verified');
select is((select count(*)::int from api.sso_find('TEST.local', null)), 1, 'a verified domain finds the connection');
select is((select client_secret from api.sso_find(null, tests.id('org_a'))), 'secret-1', 'the function reads the secret by org');
select is((select count(*)::int from api.sso_find('other.example.test', null)), 0, 'an unknown domain finds nothing');
select tests.act_as('other_owner');
select throws_ok(format($$ select api.add_sso_domain(%L, 'test.local') $$, tests.id('org_b')), 'P0001', 'domain_taken',
  'another org cannot claim a domain that is verified');

-- State
select tests.as_service();
insert into st select 'state', api.sso_begin(tests.id('org_a'), 'browser-secret-0123456789') ->> 'state';
insert into st select 'nonce', nonce from app.sso_states where state_hash = extensions.digest((select v from st where k = 'state'), 'sha256');
insert into st select 'state2', api.sso_begin(tests.id('org_a'), 'browser-secret-0123456789') ->> 'state';
select is((select nonce from api.sso_take_state((select v from st where k = 'state2'), 'another-browser-secret')), null,
  'a state started in another browser gives no nonce');
select is((select count(*)::int from api.sso_take_state((select v from st where k = 'state2'), 'browser-secret-0123456789')), 0,
  'and is consumed by that attempt');
select is((select nonce from api.sso_take_state((select v from st where k = 'state'), 'browser-secret-0123456789')), (select v from st where k = 'nonce'),
  'a state returns its nonce to the browser that started it');
select is((select count(*)::int from api.sso_take_state((select v from st where k = 'state'), 'browser-secret-0123456789')), 0, 'a state works once');
select throws_ok(format($$ select api.sso_begin(%L, 'short') $$, tests.id('org_a')), 'P0001', 'invalid_input', 'a short browser secret is refused');
select is((select count(*)::int from api.sso_take_state('nope', 'x')), 0, 'an unknown state is refused');
select tests.as_postgres();
insert into app.sso_states (state_hash, org_id, nonce, binding_hash, expires_at)
values (extensions.digest('old', 'sha256'), tests.id('org_a'), 'n', extensions.digest('b', 'sha256'), now() - interval '1 second');
select tests.as_service();
select is((select nonce from api.sso_take_state('old', 'b')), null, 'an expired state gives no nonce');
select throws_ok(format($$ select api.sso_begin(%L, 'browser-secret-0123456789') $$, tests.id('org_b')), 'P0001', 'not_found', 'no state for an org without a connection');
select tests.as_user(tests.id('owner'));
select throws_ok(format($$ select api.sso_begin(%L, 'browser-secret-0123456789') $$, tests.id('org_a')), '42501', null, 'a signed-in user cannot start a sign-in');
select tests.as_anon();
select throws_ok($$ select api.sso_complete(null, null, null, null, null, null) $$, '42501', null, 'anon cannot complete a sign-in');

-- The sign-in decision (the function verified the ID token before this)
select tests.as_service();
select throws_ok(format($$ select api.sso_complete(%L, 'https://other.example.test', 's1', 'staff@test.local', true, null) $$, tests.id('org_a')),
  'P0001', 'sso_not_available', 'a token from another issuer is refused');
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 's1', 'staff@evil.example', true, null) $$, tests.id('org_a')),
  'P0001', 'domain_not_verified', 'an address outside the verified domains is refused');
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 's1', 'staff@test.local', false, null) $$, tests.id('org_a')),
  'P0001', 'email_not_verified', 'an address the provider says is unverified is refused');
select tests.as_postgres();
select is((select count(*)::int from auth.users where email like '%evil.example'), 0, 'a refused address creates no user');
select tests.as_service();

-- an existing member links by verified-domain email and keeps their role
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-staff', 'Staff@Test.Local', true, null) ->> 'role', 'staff',
  'an existing member signs in and keeps their role');
select is((select count(*)::int from app.sso_identities where org_id = tests.id('org_a') and user_id = tests.id('staff')), 1,
  'the first sign-in links the provider identity');
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-staff', 'renamed@test.local', true, null) ->> 'user_id',
  tests.id('staff')::text, 'afterwards the provider subject decides, not the email');
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 'other-sub', 'staff@test.local', true, null) $$, tests.id('org_a')),
  'P0001', 'identity_mismatch', 'a member tied to one identity cannot be taken over by another subject');
select is((select tested_at is null from app.sso_connections where org_id = tests.id('org_a')), true, 'a staff sign-in does not mark the test');
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-owner', 'owner@test.local', true, null) ->> 'role', 'owner',
  'an owner signs in');
select is((select tested_at is not null from app.sso_connections where org_id = tests.id('org_a')), true, 'an owner''s sign-in marks the connection tested');

-- a token without email_verified needs the connection's explicit trust
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 'sub-nv', 'owner@test.local', null, null) $$, tests.id('org_a')),
  'P0001', 'email_not_verified', 'a token without email_verified is refused by default');
select tests.as_user(tests.id('owner'));
select api.save_sso_connection(tests.id('org_a'), 'https://idp.example.test', 'cid', null, true, 'staff', true);
select tests.as_service();
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-owner', 'owner@test.local', null, null) ->> 'status', 'ok',
  'it is accepted when the owner trusts the provider');
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 's', %L, true, null) $$, tests.id('org_a'), 'k' || chr(8490) || '@test.local'),
  'P0001', 'invalid_input', 'a non-ASCII address is refused');

-- just-in-time membership
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-new', 'newbie@test.local', true, null) ->> 'status', 'create_user',
  'an unknown address on a verified domain asks for an account');
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 'sub-new', 'newbie@test.local', true, %L) $$,
  tests.id('org_a'), tests.id('admin')), 'P0001', 'invalid_input', 'a created account must be the new address');
select tests.as_postgres();
select tests.create_user('newbie');
select tests.as_service();
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-new', 'newbie@test.local', true, tests.id('newbie')) ->> 'created_membership',
  'true', 'the new account gets a membership');
select is((select role::text from app.memberships where org_id = tests.id('org_a') and user_id = tests.id('newbie')), 'staff',
  'with the default role');
select tests.as_user(tests.id('owner'));
select is(api.save_sso_connection(tests.id('org_a'), 'https://idp.example.test', 'cid', null, false, 'manager') #>> '{connection,default_role}',
  'manager', 'the default role can be manager');
select tests.as_postgres();
select tests.create_user('late');
select tests.as_service();
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 'sub-late', 'late@test.local', true, null) $$, tests.id('org_a')),
  'P0001', 'not_a_member', 'without JIT a non-member is refused');

select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 'sub-ghost', 'ghost@test.local', true, null) $$, tests.id('org_a')),
  'P0001', 'not_a_member', 'without JIT no account is asked for either');

-- someone registered an address nobody proved they own (pre-hijacking)
select tests.as_postgres();
select tests.create_user('squat');
update auth.users set email_confirmed_at = null, encrypted_password = 'attacker-chosen' where id = tests.id('squat');
update app.sso_connections set jit_enabled = true where org_id = tests.id('org_a');
select tests.as_service();
select is(api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-squat', 'squat@test.local', true, null) ->> 'status', 'create_user',
  'an unconfirmed account on the address is not linked: a fresh one is created instead');
select tests.as_postgres();
select is((select count(*)::int from auth.users where id = tests.id('squat')), 0, 'and the unconfirmed account with its password is gone');
select tests.as_service();

-- operators and cross-tenant takeover
select tests.as_postgres();
create or replace function private.ext_sso_user_allowed(p_user_id uuid) returns boolean language sql stable set search_path = '' as $$ select p_user_id <> tests.id('manager') $$;
select tests.as_service();
select throws_ok(format($$ select api.sso_complete(%L, 'https://idp.example.test', 'sub-op', 'manager@test.local', true, null) $$, tests.id('org_a')),
  'P0001', 'operator_forbidden', 'a deployment can refuse an account (operators)');
select tests.as_user(tests.id('other_owner'));
select api.save_sso_connection(tests.id('org_b'), 'https://evil.example.test', 'cid', 'sec', true, 'staff');
select api.add_sso_domain(tests.id('org_b'), 'evil.example');
select tests.as_service();
select api.sso_verify_domain(tests.id('org_b'), 'evil.example', array['queuethat-sso=' || (select verify_token from app.sso_domains where org_id = tests.id('org_b') and domain = 'evil.example')]);
select throws_ok(format($$ select api.sso_complete(%L, 'https://evil.example.test', 'x', 'owner@test.local', true, null) $$, tests.id('org_b')),
  'P0001', 'domain_not_verified', 'cross-tenant: org B''s provider cannot sign in org A''s address');
select is((select count(*)::int from app.memberships where org_id = tests.id('org_b') and user_id = tests.id('owner')), 0,
  'cross-tenant: and creates no membership');
select is((select count(*)::int from api.sso_find('test.local', null) where org_id = tests.id('org_a')), 1,
  'org A''s domain still resolves to org A');

-- removing a member removes their identity; changing the provider resets trust
select tests.as_postgres();
delete from app.memberships where org_id = tests.id('org_a') and user_id = tests.id('staff');
select is((select count(*)::int from app.sso_identities where user_id = tests.id('staff')), 0, 'removing a member removes their identity');
update app.sso_connections set enforced = true where org_id = tests.id('org_a');
select tests.as_user(tests.id('owner'));
select is(api.save_sso_connection(tests.id('org_a'), 'https://idp2.example.test', 'cid', null, true, 'staff') #>> '{connection,enforced}', 'false',
  'a new issuer switches enforcement off');
select tests.as_postgres();
select is((select count(*)::int from app.sso_identities where org_id = tests.id('org_a')), 0, 'a new issuer drops the old identities');
select is((select tested_at is null from app.sso_connections where org_id = tests.id('org_a')), true, 'and clears the test');
select tests.act_as('owner');
select is(jsonb_array_length(api.remove_sso_domain(tests.id('org_a'), 'test.local') -> 'domains'), 0, 'a domain can be removed');

-- plan gate and delete
select tests.as_postgres();
insert into app.org_entitlements (org_id, key, value, reason) values (tests.id('org_a'), 'feature.sso', 'false', 'test');
select tests.as_user(tests.id('owner'));
select lives_ok(format($$ select api.save_sso_connection(%L, 'https://idp3.example.test', 'cid', null, true, 'staff') $$, tests.id('org_a')),
  'a downgraded org keeps and may edit its connection');
select tests.as_postgres();
insert into app.org_entitlements (org_id, key, value, reason) values (tests.id('org_b'), 'feature.sso', 'false', 'test');
delete from app.sso_connections where org_id = tests.id('org_b');
select tests.as_user(tests.id('other_owner'));
select throws_ok(format($$ select api.save_sso_connection(%L, 'https://idp.example.test', 'cid', 'sec', true, 'staff') $$, tests.id('org_b')),
  'P0001', 'feature_not_in_plan', 'an org whose plan lacks SSO cannot create a connection');
select tests.as_user(tests.id('owner'));
select api.delete_sso_connection(tests.id('org_a'));
select tests.as_postgres();
select is((select count(*)::int from vault.secrets where name = 'sso:' || tests.id('org_a')), 0, 'deleting the connection deletes its secret');


-- Enforcement (#327)
select tests.as_postgres();
delete from app.org_entitlements where org_id = tests.id('org_a') and key = 'feature.sso';
select tests.act_as('owner');
select api.save_sso_connection(tests.id('org_a'), 'https://idp.example.test', 'cid', 'sec', true, 'staff');
select tests.as_postgres();
insert into app.memberships (org_id, user_id, role) values (tests.id('org_a'), tests.id('staff'), 'staff') on conflict do nothing;
insert into app.sso_domains (org_id, domain, verified_at) values (tests.id('org_a'), 'test.local', now()) on conflict (org_id, domain) do update set verified_at = now();
update app.sso_connections set issuer = 'https://idp.example.test', tested_at = null, enforced = false where org_id = tests.id('org_a');
create function tests.hook(p_user text, p_method text) returns jsonb language sql as $$
  select private.sso_access_token_hook(jsonb_build_object('user_id', tests.id(p_user), 'authentication_method', p_method, 'claims', jsonb_build_object('sub', 'x')))
$$;
select tests.act_as('owner');
select throws_ok(format($$ select api.set_sso_enforced(%L, true) $$, tests.id('org_a')), 'P0001', 'not_tested', 'enforcement needs a test sign-in first');
select tests.as_service();
select api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-owner2', 'owner@test.local', true, null);
select tests.act_as('admin');
select throws_ok(format($$ select api.set_sso_enforced(%L, true) $$, tests.id('org_a')), 'P0001', 'forbidden_role', 'an admin cannot require it');
select tests.act_as('other_owner');
select throws_ok(format($$ select api.set_sso_enforced(%L, true) $$, tests.id('org_a')), 'P0001', 'not_found', 'cross-tenant: org B cannot require it for org A');
select tests.act_as('owner');
select is(api.set_sso_enforced(tests.id('org_a'), true) #>> '{connection,enforced}', 'true', 'an owner who tested it can require it');
select tests.as_postgres();
delete from app.sso_sessions;
select is(tests.hook('staff', 'password') -> 'error' ->> 'message', 'sso_required', 'a password sign-in is refused for a member on a verified domain');
select is(tests.hook('staff', 'otp') -> 'error' ->> 'http_code', '403', 'so is an emailed code');
select is(tests.hook('staff', 'recovery') -> 'error' ->> 'message', 'sso_required', 'and a recovery link');
select is(tests.hook('staff', 'token_refresh') -> 'claims' ->> 'sub', 'x', 'a refresh of an existing session passes');
select is(tests.hook('owner', 'otp') -> 'claims' ->> 'sub', 'x', 'owners always sign in by email code (break-glass)');
select is(tests.hook('other_owner', 'password') -> 'claims' ->> 'sub', 'x', 'cross-tenant: a member of another org is untouched');
select tests.as_service();
select api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-staff2', 'staff@test.local', true, null);
select tests.as_postgres();
select is(tests.hook('staff', 'password') -> 'error' ->> 'message', 'sso_required', 'an SSO sign-in does not open the door to a password sign-in method');
select is(tests.hook('staff', 'magiclink') -> 'claims' ->> 'sub', 'x', 'the session SSO just accepted passes');
select is(tests.hook('staff', 'magiclink') -> 'error' ->> 'message', 'sso_required', 'once');
select tests.as_service();
select api.sso_complete(tests.id('org_a'), 'https://idp.example.test', 'sub-staff2', 'staff@test.local', true, null);
select tests.as_postgres();
update app.sso_sessions set expires_at = now() - interval '1 second';
select is(tests.hook('staff', 'otp') -> 'error' ->> 'message', 'sso_required', 'an expired marker does not count');
update auth.users set email = 'staff@moved.example' where id = tests.id('staff');
select is(tests.hook('staff', 'password') -> 'error' ->> 'message', 'sso_required', 'changing the email address does not escape a member who signed in through the provider');
delete from app.sso_identities where user_id = tests.id('staff');
update auth.users set email = 'staff@test.local' where id = tests.id('staff');
insert into app.memberships (org_id, user_id, role) values (tests.id('org_b'), tests.id('staff'), 'owner');
select is(tests.hook('staff', 'password') -> 'claims' ->> 'sub', 'x', 'an owner of any org keeps email sign-in everywhere');
delete from app.memberships where user_id = tests.id('staff') and org_id = tests.id('org_b');
update app.sso_domains set domain = 'elsewhere.test' where org_id = tests.id('org_a') and domain = 'test.local';
select is(tests.hook('staff', 'password') -> 'claims' ->> 'sub', 'x', 'a member whose email is not on a verified domain is not required to use SSO');
select tests.act_as('owner');
select is(api.set_sso_enforced(tests.id('org_a'), false) #>> '{connection,enforced}', 'false', 'enforcement can be switched off');
select is(api.remove_sso_domain(tests.id('org_a'), 'elsewhere.test') #>> '{connection,enforced}', 'false', 'removing the last verified domain keeps it off');

select * from finish();
rollback;
