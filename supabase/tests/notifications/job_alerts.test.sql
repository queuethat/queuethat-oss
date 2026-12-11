-- #274: marking a job ready sends one "ready" alert through the outbox, again after a reopen,
-- never for other steps, never when the guest switched it off or staff took it back.
begin;
\ir ../helpers/_setup.psql
select plan(15);
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
select tests.create_world();
delete from app.business_hours;
delete from app.hours_exceptions;
insert into app.queues (id, org_id, location_id, name, ticket_prefix, kind) values
  (tests.new_id('jobs_a'), tests.id('org_a'), tests.id('loc_a'), 'Repairs', 'R', 'jobs');
select tests.new_id(k) from unnest(array['k1', 'k2', 'k3', 'k4', 'k5', 'k6', 'k7']) k;
create function tests.drop_off(p_name text, p_key text) returns uuid language plpgsql as $$
declare r api.join_result;
begin
  r := api.join_queue(tests.id('jobs_a'), null, p_name, null, null, 1, 'en', tests.id(p_key));
  return (select v.id from app.staff_visits v where v.queue_id = tests.id('jobs_a') and v.display_ticket = r.display_ticket
          order by v.joined_at desc limit 1);
end $$;
grant execute on function tests.drop_off(text, text) to authenticated;
create temp table t_ids (id uuid);
grant all on t_ids to authenticated;

select is((select notify_triggers::text from app.queues where id = tests.id('jobs_a')), '{ready,removed}',
  'a new jobs line offers the job alerts by default');

select tests.act_as('staff');
insert into t_ids select tests.drop_off('Dana', 'k1');
select tests.as_postgres();
insert into app.push_subscriptions (org_id, visit_id, endpoint, p256dh, auth)
select v.org_id, v.id, 'https://push.example/dana', 'k', 'a' from app.visits v where v.id = (select id from t_ids);
select tests.as_postgres();
insert into app.queues (id, org_id, location_id, name, ticket_prefix) values (tests.new_id('later_jobs'), tests.id('org_a'), tests.id('loc_a'), 'Later', 'L');
update app.queues set kind = 'jobs' where id = tests.id('later_jobs');
select is((select notify_triggers::text from app.queues where id = tests.id('later_jobs')), '{ready,removed}', 'a line switched to jobs before any visit gets the same defaults');
select tests.act_as('staff');

select api.transition_visit((select id from t_ids), 'work', 0, tests.id('k2'));
select is((select count(*)::int from app.notifications where template_key = 'ready'), 0, 'starting work sends nothing');
select api.transition_visit((select id from t_ids), 'ready', 1, tests.id('k3'));
select is((select count(*)::int from app.notifications where template_key = 'ready' and channel = 'push'), 1, 'ready queues one push');
select is((select vars ->> 'ticket' from app.notifications where template_key = 'ready'), 'R001', 'the message carries the ticket');
select is((select vars ->> 'status_label' from app.notifications where template_key = 'ready' limit 1), 'Ready', 'the message carries the (renamable) state label, and no status link (I-7)');
select tests.as_postgres();
select ok(api.outbox_still_relevant((select id from app.notifications where template_key = 'ready' limit 1)), 'it is worth sending while the job is ready');
select tests.act_as('staff');
select api.transition_visit((select id from t_ids), 'reopen', 2, tests.id('k4'));
select tests.as_postgres();
select ok(not api.outbox_still_relevant((select id from app.notifications where template_key = 'ready' limit 1)), 'and not once staff reopened it');
select tests.act_as('staff');
select api.transition_visit((select id from t_ids), 'ready', 3, tests.id('k5'));
select is((select count(*)::int from app.notifications where template_key = 'ready' and channel = 'push'), 2, 'ready again messages again');
select tests.as_postgres();
select ok(not api.outbox_still_relevant((select id from app.notifications where template_key = 'ready' order by event_id limit 1)), 'an older ready message is dropped once a later ready exists');
select ok(api.outbox_still_relevant((select id from app.notifications where template_key = 'ready' order by event_id desc limit 1)), 'the latest one stands');
select tests.act_as('staff');
select api.transition_visit((select id from t_ids), 'pickup', 4, tests.id('k6'));
select is((select count(*)::int from app.notifications where template_key = 'ready'), 2, 'pickup sends no further ready');

-- A guest who switched the alert off is not messaged.
select tests.as_postgres();
select tests.act_as('staff');
insert into t_ids select tests.drop_off('Lee', 'k7');
select tests.as_postgres();
insert into app.push_subscriptions (org_id, visit_id, endpoint, p256dh, auth)
select org_id, id, 'https://push.example/lee', 'k', 'a' from app.visits where id = (select id from t_ids offset 1);
insert into app.alert_preferences (visit_id, org_id, triggers) select id, org_id, '{}' from app.visits where id = (select id from t_ids offset 1);
select tests.act_as('staff');
select api.transition_visit((select id from t_ids offset 1), 'ready', 0, gen_random_uuid());
select is((select count(*)::int from app.notifications where template_key = 'ready' and visit_id = (select id from t_ids offset 1)), 0, 'a guest who switched ready off is not messaged');

-- Webhooks and templates.
select tests.as_postgres();
select lives_ok($$ update app.webhook_endpoints set event_types = array['visit.ready', 'visit.picked_up', 'visit.in_progress'] where id = tests.id('webhook_a') $$,
  'webhook endpoints can subscribe to the job events');
select is((select count(*)::int from app.notification_templates where trigger = 'ready' and org_id is null and channel in ('push', 'email', 'console', 'telegram', 'sms')), 6,
  'the ready message has defaults for every channel');
select * from finish();
rollback;
