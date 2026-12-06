-- Extension hooks 4 (migration ..._extension_hooks_4): outbound channels a deployment adds. The hooks
-- do nothing here; a deployment's body takes effect without redefining the outbox functions.
begin;
\ir ../helpers/_setup.psql
select plan(11);
select tests.create_world();

select function_returns('private', 'ext_visit_recipients', array['app.visits', 'text'], 'setof record', 'ext_visit_recipients returns rows');
select function_returns('private', 'ext_recipient', array['app.notification_channel', 'uuid', 'uuid'], 'jsonb', 'ext_recipient returns jsonb');
select function_returns('private', 'ext_own_opt_in', array['app.notification_channel'], 'boolean', 'ext_own_opt_in returns boolean');
select function_returns('private', 'ext_staff_device_valid', array['text', 'text', 'text', 'text', 'text'], 'boolean', 'ext_staff_device_valid returns boolean');
select function_returns('private', 'ext_staff_channel', array['text'], 'app.notification_channel', 'ext_staff_channel returns a channel');
select is_empty(
  $$ select p.oid::regprocedure::text from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'private' and p.proname like 'ext\_%'
       and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) $$,
  'no client role can call a hook directly');

-- Here they change nothing.
select is((select count(*)::int from private.ext_visit_recipients((select v from app.visits v where v.id = tests.id('visit_a')), 'called')), 0, 'no extra recipients');
select is(private.ext_own_opt_in('push'), false, 'no channel is its own opt-in');
select is(private.ext_staff_device_valid('ios', repeat('ab', 32), null, null, null), false, 'an unknown staff platform is not valid');
select throws_ok(format($$ select api.register_staff_device(%L, 'ios', %L) $$, tests.id('org_a'), repeat('ab', 32)), null, null, 'so registering one is refused');

-- A deployment's body takes effect.
create or replace function private.ext_staff_device_valid(p_platform text, p_token text, p_endpoint text, p_p256dh text, p_auth text) returns boolean
language sql immutable set search_path = '' as $$ select p_platform = 'fixture' $$;
select tests.act_as('staff');
select throws_ok(format($$ select api.register_staff_device(%L, 'fixture', %L) $$, tests.id('org_a'), repeat('ab', 32)), '23514', null,
  'an added platform passes validation (the table constraint is the deployment''s to widen)');

select * from finish();
rollback;
