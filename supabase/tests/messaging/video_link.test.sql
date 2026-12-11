-- #277: a video meeting link for a service or staff member, given to the guest only while called or serving.
begin;
\ir ../helpers/_setup.psql
select plan(22);
delete from vault.secrets where name in ('dispatcher_url', 'dispatcher_key');
select tests.create_world();
select tests.new_visit('plain', 'queue_a');
select tests.new_visit('video', 'queue_a');
select tests.new_visit('mine', 'queue_a');
select private.set_actor('system', null);
update app.visits set service_id = tests.id('service_a') where id in (tests.id('video'), tests.id('mine'));
update app.visits set contact_id = tests.id('contact_a') where id in (tests.id('video'), tests.id('plain'));
update app.guest_contacts set verified_at = now() where id = tests.id('contact_a');

create function tests.link(p_name text) returns text language sql as $$
  select (private.visit_status((select v from app.visits v where v.id = tests.id(p_name)))).video_link
$$;
create function tests.call(p_name text) returns void language plpgsql as $$
begin
  perform private.set_actor('system', null, 'call');
  update app.visits set status = 'called', called_at = now(), call_count = call_count + 1 where id = tests.id(p_name);
end $$;

-- AC4: only https links on meeting hosts.
select ok(private.video_link_ok('https://meet.google.com/abc-defg-hij')
          and private.video_link_ok('https://us02web.zoom.us/j/123456789?pwd=abc')
          and private.video_link_ok('https://zoom.us/j/1')
          and private.video_link_ok('https://teams.microsoft.com/l/meetup-join/19%3ameeting')
          and private.video_link_ok('https://acme.webex.com/meet/pat')
          and private.video_link_ok('https://whereby.com/front-desk'), 'AC4: meeting links on the known hosts pass');
select ok(not (private.video_link_ok('http://meet.google.com/abc')
            or private.video_link_ok('https://evil.example/zoom.us')
            or private.video_link_ok('https://zoom.us.evil.example/j/1')
            or private.video_link_ok('https://evilzoom.us/j/1')
            or private.video_link_ok('https://user@meet.google.com/abc')
            or private.video_link_ok('https://meet.google.com:8443/abc')
            or private.video_link_ok('https://meet.google.com/a"><script>')
            or private.video_link_ok('https://meet.google.com/linkredirect?dest=https%3A%2F%2Fevil.example')
            or private.video_link_ok('https://docs.zoom.us/doc/phish')
            or private.video_link_ok('https://us02web.zoom.us/j/1?u=https://evil.example')
            or private.video_link_ok('https://acme.webex.com/community/page')
            or private.video_link_ok(E'https://meet.google.com/a‮b')), 'AC4: anything else is refused');
select throws_ok($$ update app.services set video_link = 'http://meet.google.com/abc' where id = tests.id('service_a') $$,
  '23514', 'video_link_invalid', 'AC4: the database refuses a non-https service link');
select throws_ok($$ update app.memberships set video_link = 'https://evil.example/j/1'
                   where org_id = tests.id('org_a') and user_id = tests.id('staff') $$,
  '23514', 'video_link_invalid', 'AC4: and a staff link on another host');
-- Self-hosters add their own meeting host.
update private.deployment_settings set video_link_hosts = array['*.jitsi.example.org'];
select ok(private.video_link_ok('https://meet.jitsi.example.org/room') and not private.video_link_ok('https://jitsi.example.org.evil/room'),
  'an operator host list adds hosts');
update private.deployment_settings set video_link_hosts = '{}';

-- AC1: no link configured, nothing changes.
select tests.call('plain');
select is(tests.link('plain'), null, 'AC1: without a link the status page has none');
select is((select body from app.notification_templates where org_id is null and trigger = 'called' and channel = 'sms' and locale = 'en'),
  'It''s your turn: {ticket}. [Please go to {counter}.] [Join the video call: {video_link}]', 'the called text names the link in an optional segment');
select ok(exists (select 1 from app.notifications where visit_id = tests.id('plain') and template_key = 'called'),
  'AC1: the called message is still sent');
select is((select bool_or(vars ? 'video_link') from app.notifications where visit_id = tests.id('plain') and template_key = 'called'),
  false, 'AC1: no link, no video_link in any called message');

-- AC6: another org's owner cannot set this service's link.
select is(tests.probe('other_owner', $$ with u as (update app.services set video_link = 'https://meet.google.com/abc-defg-hij'
  where id = tests.id('service_a') returning 1) select count(*) from u $$), 'deny', 'AC6: another org cannot set the link');
select tests.act_as('manager');
update app.services set video_link = 'https://meet.google.com/abc-defg-hij' where id = tests.id('service_a');
select tests.as_postgres();

-- Only owners set a staff member's link: not the member themselves, not another org.
select is(tests.probe('manager', $$ with u as (update app.memberships set video_link = 'https://whereby.com/me'
  where user_id = tests.id('manager') returning 1) select count(*) from u $$), 'deny', 'a manager cannot set their own link');
select is(tests.probe('other_owner', $$ with u as (update app.memberships set video_link = 'https://whereby.com/x'
  where org_id = tests.id('org_a') returning 1) select count(*) from u $$), 'deny', 'AC6: another org cannot set a staff link');

-- AC2: a waiting guest has no link; a called one does, in the message too.
select is(tests.link('video'), null, 'AC2: a waiting guest''s payload has no link');
select tests.call('video');
select is(tests.link('video'), 'https://meet.google.com/abc-defg-hij', 'AC2: a called guest sees the service link');
select is((select vars ->> 'video_link' from app.notifications where visit_id = tests.id('video') and template_key = 'called' and channel = 'sms'),
  'https://meet.google.com/abc-defg-hij', 'AC2: the called message carries it');
select is(private.sms_safe_vars('{"video_link": "https://meet.google.com/abc-defg-hij"}', 'en', 'Org A') ->> 'video_link',
  'https://meet.google.com/abc-defg-hij', 'a meeting link survives the SMS rules');
select is(private.sms_safe_vars('{"video_link": "https://evil.example/x"}', 'en', 'Org A') ? 'video_link', false,
  'any other link never reaches a text');
select private.set_actor('system', null, 'start');
update app.visits set status = 'serving', serving_at = now() where id = tests.id('video');
select is(tests.link('video'), 'https://meet.google.com/abc-defg-hij', 'AC2: still shown while serving');
select private.set_actor('system', null, 'complete');
update app.visits set status = 'served', finished_at = now() where id = tests.id('video');
select is(tests.link('video'), null, 'and gone once served');

-- AC3: the assigned staff member's link beats the service's.
update app.memberships set video_link = 'https://us02web.zoom.us/j/555' where org_id = tests.id('org_a') and user_id = tests.id('staff');
select private.set_actor('system', null);
update app.visits set assigned_staff_id = tests.id('staff') where id = tests.id('mine');
select tests.call('mine');
select is(tests.link('mine'), 'https://us02web.zoom.us/j/555', 'AC3: staff link overrides the service link');

-- AC6: a staff member of org A assigned to org B's visit gives that visit no link.
insert into app.queues (id, org_id, location_id, name, ticket_prefix)
values (tests.new_id('queue_b'), tests.id('org_b'), tests.id('loc_b'), 'B line', 'B');
select tests.new_visit('foreign', 'queue_b');
select private.set_actor('system', null);
update app.visits set assigned_staff_id = tests.id('staff') where id = tests.id('foreign');
select tests.call('foreign');
select is(tests.link('foreign'), null, 'AC6: another org''s guest never gets this org''s link');

-- AC5 (I-5): only the guest's own status, the called message and the booking page read the link.
select is((select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text) from pg_proc p
           where p.pronamespace in ('api'::regnamespace, 'private'::regnamespace)
             and p.prosrc ~ 'video_link\M' and p.proname not in ('video_link_ok', 'check_video_link')),
  array['private.appointment_status_of(app.appointments)', 'private.enqueue_for_event()', 'private.sms_safe_vars(jsonb,text,text)', 'private.template_variables(text)',
        'private.visit_status(app.visits)', 'private.visit_video_link(app.visits)'],
  'AC5: no display, kiosk or realtime function reads the link');

select * from finish();
