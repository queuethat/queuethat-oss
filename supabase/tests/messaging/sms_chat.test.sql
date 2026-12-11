-- #275: a guest's free-text reply goes into the visit chat; staff answers go back by the same channel.
begin;
\ir ../helpers/_setup.psql
select plan(31);
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
select tests.create_world();
select tests.new_visit('late', 'queue_a');
select tests.new_visit('twin1', 'queue_a');
select tests.new_visit('twin2', 'queue_a');
select tests.new_visit('webby', 'queue_a');
select private.set_actor('system', null);
update app.visits set guest_phone_e164 = '+14155550177' where id = tests.id('late');
update app.visits set guest_phone_e164 = '+14155550188' where id in (tests.id('twin1'), tests.id('twin2'));

create function tests.inbound(p_org text, p_from text, p_body text, p_id text, p_channel text default 'sms') returns text
language sql as $$
  select (api.process_inbound_message(tests.id(p_org), p_channel, p_from, '+14155550000', p_body, 'twilio', p_id)).handled_as
$$;
grant execute on function tests.inbound(text, text, text, text, text) to service_role;

-- AC1: free text from the number of one active visit lands in its chat, even with the web chat off.
select tests.as_service();
select is(tests.inbound('org_a', '+14155550177', 'running 5 late', 'm1'), 'chat', 'AC1: free text goes to the chat');
select tests.as_postgres();
select is((select sender || ':' || channel || ':' || body from app.visit_messages where visit_id = tests.id('late')),
  'guest:sms:running 5 late', 'AC1: stored as the guest''s message, marked as a text');
select is((select visit_id from app.inbound_messages where provider_message_id = 'm1'), tests.id('late'),
  'the inbound row names the visit');
select is((select count(*) from app.notifications where visit_id = tests.id('late') and template_key = 'reply_commands'),
  0::bigint, 'no commands hint for a message staff will read');

-- Keywords and commands keep priority.
select tests.as_service();
select is(tests.inbound('org_a', '+14155550177', 'C', 'm2'), 'confirm', 'a command word is still a command');
select is(tests.inbound('org_a', '+14155550177', 'HELP', 'm3'), 'help', 'a carrier keyword is still a keyword');
select tests.as_postgres();
select is((select count(*) from app.visit_messages where visit_id = tests.id('late')), 1::bigint,
  'neither reached the chat');

-- AC2: several active visits, or none: no guessing.
select tests.as_service();
select is(tests.inbound('org_a', '+14155550188', 'which one?', 'm4'), 'unhandled', 'AC2: two active visits stay unhandled');
select is(tests.inbound('org_a', '+14155550111', 'hello', 'm5'), 'unhandled', 'AC2: an unknown number stays unhandled');
-- Cross-tenant: org B's number never reaches org A's visit, nor the reverse.
select is(tests.inbound('org_b', '+14155550177', 'hi from b', 'm6'), 'unhandled', 'org B''s number does not reach org A''s guest');
select tests.as_postgres();
select is((select count(*) from app.visit_messages where visit_id in (tests.id('twin1'), tests.id('twin2'))), 0::bigint,
  'AC2: no chat rows for the twins');
select is((select count(*) from app.notifications where visit_id in (tests.id('twin1'), tests.id('twin2'))
           and template_key = 'reply_multiple'), 1::bigint, 'AC2: the twins get the existing reply_multiple');

-- Long bodies are cut to the chat's 500 characters; the web chat's rate limit applies.
select tests.as_service();
select is(tests.inbound('org_a', '+14155550177', repeat('a', 700), 'm7'), 'chat', 'a long text goes to the chat');
select tests.as_postgres();
select is((select length(body) || right(body, 1) from app.visit_messages where visit_id = tests.id('late') order by id desc limit 1),
  '500…', 'cut to 500 characters');
select tests.as_service();
select tests.inbound('org_a', '+14155550177', 'spam ' || i, 'r' || i) from generate_series(1, 8) i;
select is(tests.inbound('org_a', '+14155550177', 'one too many', 'r9'), 'unhandled', 'the 11th in 5 minutes is not added');

-- WhatsApp free text goes to the chat too.
select tests.as_postgres();
delete from app.visit_messages where visit_id = tests.id('late');
select tests.as_service();
select is(tests.inbound('org_a', '+14155550177', 'on WhatsApp now', 'w1', 'whatsapp'), 'chat', 'WhatsApp free text goes to the chat');

-- AC3: staff answer by the guest's channel through the outbox.
select tests.as_postgres();
delete from app.visit_messages where visit_id = tests.id('late');
select tests.as_service();
select tests.inbound('org_a', '+14155550177', 'can I bring my son?', 'm8');
select tests.act_as('staff');
select is((api.staff_send_message(tests.id('late'), 'Yes, of course', gen_random_uuid())).sender, 'staff',
  'AC3: staff answer although the queue''s web chat is off');
select tests.as_postgres();
select is((select channel || ':' || (vars ->> 'reply') || ':' || recipient_ref from app.notifications
           where visit_id = tests.id('late') and template_key = 'reply_staff'),
  'sms:Yes, of course:' || tests.id('late'), 'AC3: queued as reply_staff by SMS to the guest');
select is((select channel from app.visit_messages where visit_id = tests.id('late') and sender = 'staff'), 'sms',
  'the answer is marked as sent by text');
select ok(private.is_urgent_template('reply_staff'), 'a reply to the guest''s text skips quiet hours');

-- Tenant-text rules for an SMS answer.
select tests.act_as('staff');
select throws_ok($$ select api.staff_send_message(tests.id('late'), 'See https://example.com', gen_random_uuid()) $$,
  'P0001', 'template_guard', 'a link cannot go by SMS');
select throws_ok($$ select api.staff_send_message(tests.id('late'), repeat('word ', 100), gen_random_uuid()) $$,
  'P0001', 'template_guard', 'over 3 segments cannot go by SMS');

-- At most 10 text answers per visit per 5 minutes.
select tests.as_postgres();
insert into app.visit_messages (org_id, location_id, visit_id, sender, body, channel)
select org_id, location_id, id, 'staff', 'earlier', 'sms' from app.visits, generate_series(1, 9) where id = tests.id('late');
select tests.act_as('staff');
select throws_ok($$ select api.staff_send_message(tests.id('late'), 'one more', gen_random_uuid()) $$,
  'P0001', 'rate_limited', 'the 11th text answer in 5 minutes is refused');

-- The same rules for a WhatsApp answer.
select tests.as_postgres();
delete from app.visit_messages where visit_id = tests.id('late');
select tests.as_service();
select tests.inbound('org_a', '+14155550177', 'on WhatsApp', 'w2', 'whatsapp');
select tests.act_as('staff');
select throws_ok($$ select api.staff_send_message(tests.id('late'), 'call 415 555 0100', gen_random_uuid()) $$,
  'P0001', 'template_guard', 'a phone number cannot go by WhatsApp either');

-- AC4: a number that sent STOP gets nothing, and staff are told why.
select tests.as_service();
select tests.inbound('org_a', '+14155550177', 'still here', 'm9');
select tests.inbound('org_a', '+14155550177', 'STOP', 'm10');
select tests.act_as('staff');
select throws_ok($$ select api.staff_send_message(tests.id('late'), 'ok', gen_random_uuid()) $$,
  'P0001', 'suppressed', 'AC4: a STOPped number is not texted and staff see why');
select tests.as_postgres();
delete from app.suppressions;

-- AC5: a replayed provider message id adds no second chat row.
select tests.as_service();
select is(tests.inbound('org_a', '+14155550177', 'still here', 'm9'), 'chat', 'AC5: a replay returns the first result');
select tests.as_postgres();
select is((select count(*) from app.visit_messages where visit_id = tests.id('late') and body = 'still here'), 1::bigint,
  'AC5: and adds no second chat row');

-- A guest who never texted: the queue's chat setting still rules.
select tests.act_as('staff');
select throws_ok($$ select api.staff_send_message(tests.id('webby'), 'hi', gen_random_uuid()) $$,
  'P0001', 'chat_disabled', 'no text and chat off: chat_disabled as before');

-- Cross-tenant: org B's owner cannot answer org A's guest.
select tests.act_as('other_owner');
select throws_ok($$ select api.staff_send_message(tests.id('late'), 'hi', gen_random_uuid()) $$,
  'P0001', 'not_found', 'another org cannot answer the guest');

-- The claim-time SMS rules keep a clean answer and replace anything else.
select tests.as_postgres();
select is(private.sms_safe_vars('{"reply": "Yes, of course"}', 'en', 'Org A') ->> 'reply', 'Yes, of course',
  'a clean answer passes as typed');
select is(private.sms_safe_vars('{"reply": "go to bit.ly/x"}', 'en', 'Org A') ->> 'reply',
  'We have a message for you. Please ask at the front desk.', 'an answer with a link is replaced');

select * from finish();
rollback;
