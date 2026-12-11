-- #276: an ungated review request after the visit.
begin;
\ir ../helpers/_setup.psql
select plan(17);
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
select tests.create_world();
select tests.new_visit('first', 'queue_a');
select tests.new_visit('again', 'queue_a');
select tests.new_visit('missed', 'queue_a');
select tests.new_visit('off', 'queue_a');
select private.set_actor('system', null);
update app.visits set contact_id = tests.id('contact_a') where id in (tests.id('first'), tests.id('again'), tests.id('off'));
-- A verified number with SMS consent (the fixture contact).
update app.guest_contacts set verified_at = now() where id = tests.id('contact_a');

create function tests.finish(p_name text, p_status text) returns void language plpgsql as $$
declare vid uuid := tests.id(p_name);
begin
  perform private.set_actor('system', null, 'call');
  update app.visits set status = 'called', called_at = now() where id = vid;
  if p_status = 'served' then
    perform private.set_actor('system', null, 'start');
    update app.visits set status = 'serving', serving_at = now() where id = vid;
    perform private.set_actor('system', null, 'complete');
    update app.visits set status = 'served', finished_at = now() where id = vid;
  else
    perform private.set_actor('system', null, 'no_show');
    update app.visits set status = 'no_show', finished_at = now() where id = vid;
  end if;
end $$;
create function tests.reviews(p_name text) returns bigint language sql as $$
  select count(*) from app.notifications where visit_id = tests.id(p_name) and template_key = 'review_request'
$$;

-- AC1: off by default: nothing is sent and the status page shows no link.
select tests.finish('off', 'served');
select is(tests.reviews('off'), 0::bigint, 'AC1: with the setting off nothing is queued');
select is((private.visit_status((select v from app.visits v where v.id = tests.id('off')))).review_url, null,
  'AC1: and the status page shows no link');

-- AC5: the database refuses links that are not https on a known review site.
select throws_ok($$ update app.locations set review_url = 'http://search.google.com/local/writereview?placeid=x'
                   where id = tests.id('loc_a') $$, '23514', null, 'AC5: http is refused');
select throws_ok($$ update app.locations set review_url = 'https://evil.example/review' where id = tests.id('loc_a') $$,
  '23514', null, 'AC5: an unknown host is refused');
select throws_ok($$ update app.locations set review_url = 'https://user@search.google.com/x' where id = tests.id('loc_a') $$,
  '23514', null, 'AC5: credentials in the link are refused');
select throws_ok($$ update app.locations set review_request_enabled = true where id = tests.id('loc_a') $$,
  '23514', null, 'turning it on needs a link');

-- Cross-tenant: another org's owner cannot turn it on here.
select is(tests.probe('other_owner', $$ with u as (update app.locations set review_request_enabled = true,
    review_url = 'https://search.google.com/local/writereview?placeid=ChIJxxxxxxxxxx'
  where id = tests.id('loc_a') returning 1) select count(*) from u $$), 'deny',
  'AC7: another org cannot change this location''s review setting');
select tests.act_as('owner');
update app.locations set review_request_enabled = true,
  review_url = 'https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4'
where id = tests.id('loc_a');
select tests.as_postgres();

-- AC4: a low rating changes nothing: no rating is read.
insert into app.visit_feedback (org_id, location_id, visit_id, rating)
values (tests.id('org_a'), tests.id('loc_a'), tests.id('first'), 1);

-- AC2: one message, after the delay, on the guest's consented channel.
select tests.finish('first', 'served');
select is(tests.reviews('first'), 1::bigint, 'AC2 + AC4: a served guest who rated 1 star gets the request');
select is((select channel || ':' || (vars ->> 'review_link') from app.notifications
           where visit_id = tests.id('first') and template_key = 'review_request'),
  'sms:https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4', 'AC2: by SMS with the link');
select ok((select next_attempt_at between now() + interval '29 minutes' and now() + interval '31 minutes'
           from app.notifications where visit_id = tests.id('first') and template_key = 'review_request'),
  'AC2: after the 30-minute default delay');
select ok(api.outbox_still_relevant((select id from app.notifications where visit_id = tests.id('first')
                                     and template_key = 'review_request')), 'still relevant while served');
select is((private.visit_status((select v from app.visits v where v.id = tests.id('first')))).review_url,
  'https://search.google.com/local/writereview?placeid=ChIJN1t_tDeuEmsRUsoyG83frY4', 'the status page shows the same link');

-- AC6: quiet hours defer it (it is not urgent) instead of dropping it.
select ok(not private.is_urgent_template('review_request'), 'AC6: a review request waits for the send window');

-- AC2: a no-show gets none.
select tests.finish('missed', 'no_show');
select is(tests.reviews('missed'), 0::bigint, 'AC2: a no-show gets none');

-- AC3: the same guest served again within 30 days gets no second one.
select tests.finish('again', 'served');
select is(tests.reviews('again'), 0::bigint, 'AC3: one request per guest per location in 30 days');

-- Turning it off stops a queued request.
update app.locations set review_request_enabled = false where id = tests.id('loc_a');
select ok(not api.outbox_still_relevant((select id from app.notifications where visit_id = tests.id('first')
                                         and template_key = 'review_request')), 'turning it off drops what is queued');

-- The SMS rules drop a link that is not a review link.
select is(private.sms_safe_vars('{"review_link": "https://evil.example/x"}', 'en', 'Org A') ? 'review_link', false,
  'a link that is not a review link never reaches a text');

select * from finish();
rollback;
