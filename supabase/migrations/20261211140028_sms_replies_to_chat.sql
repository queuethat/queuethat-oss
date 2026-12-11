-- #275 Two-way SMS: a guest's free-text reply (SMS, or WhatsApp) lands in the visit's staff chat, and
-- a staff answer to a texted message goes back by the same channel through the outbox (I-11).
--
-- Alternatives: (1) route into the existing visit chat (chosen): one inbox for staff, no new entry
-- point, and the console's unread counts, alerts and retention already apply; (2) a separate SMS
-- inbox: duplicates the chat UI and splits one guest's conversation in two.
--
-- Rules owned here: keywords, join keywords and the C/L commands keep priority; free text goes to
-- the chat only when the number has exactly one active visit at the org (no guessing), within the
-- web chat's rate limits. Inbound texts reach the chat even when the queue's web chat is off, and
-- staff may answer them; the answer is sent as reply_staff (a reply_*: exempt from quiet hours,
-- always relevant), once per message. On SMS the answer must pass the tenant-text rules
-- (private.sms_text_problem, at most 3 segments framed) or staff_send_message raises template_guard.

alter table app.visit_messages
  add column channel text not null default 'web' check (channel in ('web', 'sms', 'whatsapp'));
comment on column app.visit_messages.channel is
  'How the message travelled: web (status page or console only), sms or whatsapp (a guest''s text, or a staff '
  'answer sent back by text).';

alter table app.inbound_messages drop constraint inbound_messages_handled_as_check;
alter table app.inbound_messages add constraint inbound_messages_handled_as_check
  check (handled_as in ('stop', 'start', 'help', 'confirm', 'leave', 'join', 'join_closed', 'chat', 'unhandled', 'stored'));

alter table app.notification_templates drop constraint notification_templates_trigger_check;
alter table app.notification_templates add constraint notification_templates_trigger_check
  check (trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'broadcast', 'removed',
                     'served', 'help', 'support.break_glass', 'org.ownership_transferred',
                     'appointment_reminder', 'appointment_confirmed', 'joined', 'no_show_warning', 'event_cancelled',
                     'slot_offer', 'reply_confirmed', 'reply_left', 'reply_commands', 'reply_multiple',
                     'reply_join', 'reply_join_closed', 'usage_alert', 'broadcast_marketing', 'report_summary',
                     'credit_low', 'receipt', 'reply_verify', 'payment_failed', 'payment_grace_ending',
                     'support_request', 'support_confirmation', 'appointment_expired', 'reply_confirm_number',
                     'sms_paused', 'sms_paused_operator', 'sms_warning_operator', 'sms_digest_operator',
                     'incident_notice', 'incident_reported_operator', 'guest_incident_notice',
                     'waiver_records_expiring', 'member_verify', 'webhook_disabled', 'price_change',
                     'staff_joined', 'staff_arrived', 'staff_replied', 'reply_staff'));

-- redefines private.template_variables from 20261101225212_phone_verification.sql
create or replace function private.template_variables(p_trigger text) returns text[]
language sql immutable set search_path = '' as $$
  select case
    when p_trigger = 'broadcast' then array['ticket', 'eta_range']
    when p_trigger = 'help' then array['business_name', 'support_contact']
    when p_trigger = 'reply_join' then array['ticket', 'position', 'queue_name']
    when p_trigger = 'reply_verify' then array['code']
    when p_trigger = 'reply_staff' then array['reply']
    when p_trigger like 'reply\_%' then array[]::text[]
    when p_trigger in ('called', 'almost_up', 'position_changed', 'eta_changed', 'removed', 'served',
                       'joined', 'no_show_warning') then
      array['guest_first_name', 'ticket', 'queue_name', 'location_name', 'counter', 'eta_range',
            'status_link', 'appointment_time', 'business_phone', 'unsubscribe_url', 'position']
  end
$$;

-- The staff member's words are the whole message; the frame (business name, opt-out line) is added
-- by the claim like every guest SMS.
insert into app.notification_templates (trigger, channel, body) values
  ('reply_staff', 'sms', '{reply}'),
  ('reply_staff', 'whatsapp', '{reply}');

-- redefines private.sms_safe_vars from 20261108005646_sms_safe_names.sql
create or replace function private.sms_safe_vars(p_vars jsonb, p_locale text, p_org_name text) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  v jsonb := coalesce(p_vars, '{}'::jsonb);
  es boolean := p_locale = 'es';
  v_business text := coalesce(private.sms_safe_label(p_org_name, null), 'QueueThat');
  s text;
begin
  if v ? 'location_name' then
    v := v || jsonb_build_object('location_name', private.sms_safe_label(v ->> 'location_name', v_business));
  end if;
  if v ? 'business_name' then
    v := v || jsonb_build_object('business_name', private.sms_safe_label(v ->> 'business_name', v_business));
  end if;
  if v ? 'queue_name' then
    v := v || jsonb_build_object('queue_name',
      private.sms_safe_label(v ->> 'queue_name', case when es then 'la fila' else 'the queue' end));
  end if;
  if v ? 'counter' then
    v := v || jsonb_build_object('counter',
      private.sms_safe_label(v ->> 'counter', case when es then 'el mostrador' else 'the front desk' end));
  end if;
  if v ? 'guest_first_name' then
    v := v || jsonb_build_object('guest_first_name',
      coalesce(private.sms_term_free(private.sms_guest_name(v ->> 'guest_first_name')), case when es then 'hola' else 'there' end));
  end if;
  -- A staff answer to the guest's own text: staff_send_message refused anything that breaks the tenant-text
  -- rules, so this only catches a row queued some other way.
  if v ? 'reply' then
    v := v || jsonb_build_object('reply', coalesce(private.sms_term_free(btrim(v ->> 'reply')),
      case when es then 'Tenemos un mensaje para ti. Pregunta en el mostrador.' else 'We have a message for you. Please ask at the front desk.' end));
  end if;
  -- Any other tenant text (service and event names, ...) is a name too; only these system values pass as they are.
  for s in select key from jsonb_each(v) where jsonb_typeof(value) = 'string'
           and key <> all (array['location_name', 'business_name', 'queue_name', 'counter', 'guest_first_name',
                                 'business_phone', 'support_contact', 'ticket', 'position', 'eta_range', 'appointment_time',
                                 'code', 'offer_expires', 'starts_epoch', 'status_link', 'org_legal_name', 'org_postal_address',
                                 'reply'])
  loop
    v := v || jsonb_build_object(s, private.sms_safe_label(v ->> s, case when es then 'tu visita' else 'your visit' end));
  end loop;
  -- Contact details: a phone number or one plain email address, nothing else.
  if v ? 'business_phone' then
    s := btrim(v ->> 'business_phone');
    if s !~ '^\+?[0-9 ().-]{7,20}$' then
      v := v - 'business_phone';
    end if;
  end if;
  if v ? 'support_contact' then
    s := btrim(v ->> 'support_contact');
    if s !~ '^\+?[0-9 ().-]{7,20}$' and s !~ '^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9-]{1,63}(\.[A-Za-z0-9-]{1,63}){1,3}$' then
      v := v || jsonb_build_object('support_contact', 'support@queuethat.com');
    end if;
  end if;
  return v;
end $$;
comment on function private.sms_safe_vars(jsonb, text, text) is
  'The one place tenant and guest text is made safe for an SMS: location, business, queue and counter names through '
  'private.sms_safe_label (neutral fallback when not a plain name), the guest''s first name through private.sms_guest_name, '
  'business_phone and support_contact reduced to a phone number or one email address, a staff reply (reply) kept '
  'only while private.sms_text_problem finds nothing in it. Other variables pass unchanged.';

-- redefines private.whatsapp_decision from 20261031023227_wa_join.sql
create or replace function private.whatsapp_decision(
  p_org uuid, p_contact uuid, p_category app.message_category, p_queue uuid, p_locale text, p_template_key text
) returns table (mode text, reason text)
language plpgsql stable security definer set search_path = '' as $$
begin
  -- An answer to what the guest just wrote needs no earlier opt-in: their message opened the window.
  if p_template_key in ('reply_join', 'reply_join_closed', 'reply_staff') and coalesce((select gc.whatsapp_window_until > now()
                   from app.guest_contacts gc where gc.id = p_contact and gc.org_id = p_org), false) then
    return query select 'session'::text, null::text;
  elsif not coalesce((select c.status = 'granted' and c.revoked_at is null
                   from app.consents c
                   where c.org_id = p_org and c.contact_id = p_contact and c.channel = 'whatsapp' and c.purpose = p_category
                   order by c.captured_at desc limit 1), false) then
    return query select null::text, 'no_consent'::text;
  elsif p_category = 'transactional' and coalesce((select gc.whatsapp_window_until > now()
                   from app.guest_contacts gc where gc.id = p_contact and gc.org_id = p_org), false) then
    return query select 'session'::text, null::text;
  elsif exists (select 1
                from private.resolve_template(p_org, p_queue, p_template_key, 'whatsapp', p_locale) t
                join app.whatsapp_templates w on w.template_id = t.id and w.org_id = p_org
                where w.status = 'approved'
                  and w.wa_category = case p_category when 'transactional' then 'utility' else 'marketing' end) then
    return query select 'template'::text, null::text;
  else
    return query select null::text, 'no_approved_template'::text;
  end if;
end $$;
comment on function private.whatsapp_decision(uuid, uuid, app.message_category, uuid, text, text) is
  'How a WhatsApp message may go out: session (the contact''s 24 h window is open and the message answers what the '
  'guest wrote: reply_join, reply_join_closed, reply_staff; or consent and transactional), template (consent and an '
  'approved template), else null with the reason. Mode only: api.claim_outbox still decides consent for every row.';

/** A free-text message from a number with exactly one active visit at the org goes into that visit's chat. */
create function private.apply_inbound_chat(p_inbound_id bigint) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  m app.inbound_messages;
  v app.visits;
  n int;
  v_body text;
begin
  select * into m from app.inbound_messages where id = p_inbound_id;
  if not found then
    raise exception 'not_found';
  end if;
  -- The sender's active visits in THIS org only; another org's visit is never read.
  select count(*) into n from app.visits x
  where x.org_id = m.org_id and x.status in ('expected', 'waiting', 'called', 'serving') and x.anonymized_at is null
    and (x.contact_id = m.matched_contact_id or (x.contact_id is null and x.guest_phone_e164 = m.from_value_e164))
    and (m.matched_contact_id is not null or x.contact_id is null);
  if n <> 1 then
    return null; -- none, or several: never guess which visit is meant
  end if;
  select x.* into v from app.visits x
  where x.org_id = m.org_id and x.status in ('expected', 'waiting', 'called', 'serving') and x.anonymized_at is null
    and (x.contact_id = m.matched_contact_id or (x.contact_id is null and x.guest_phone_e164 = m.from_value_e164))
    and (m.matched_contact_id is not null or x.contact_id is null)
  for update;
  -- The web chat's limits (counted under the visit lock, so parallel deliveries cannot pass them together): 10 per visit per 5 minutes, 120 per location per minute.
  if (select count(*) from app.visit_messages
      where visit_id = v.id and sender = 'guest' and created_at > now() - interval '5 minutes') >= 10
     or (select count(*) from app.visit_messages
         where location_id = v.location_id and sender = 'guest' and created_at > now() - interval '1 minute') >= 120 then
    return null;
  end if;
  v_body := case when length(m.body) > 500 then left(m.body, 499) || '…' else m.body end;
  insert into app.visit_messages (org_id, location_id, visit_id, sender, body, channel)
  values (v.org_id, v.location_id, v.id, 'guest', v_body, m.channel::text);
  perform private.bump_queue_version(v.queue_id);
  return 'chat';
end $$;
comment on function private.apply_inbound_chat(bigint) is
  'Appends an inbound text to the chat of the sender''s single active visit (expected, waiting, called or serving) '
  'in the message''s org, cut to 500 characters, and signals the queue. Returns chat, or null when the sender has no '
  'or several active visits, or the visit is over the web chat''s rate limits.';
revoke all on function private.apply_inbound_chat(bigint) from public, anon, authenticated;

-- redefines api.process_inbound_message from 20261031023227_wa_join.sql
create or replace function api.process_inbound_message(p_org_id uuid, p_channel text, p_from text, p_to text,
  p_body text, p_provider text, p_provider_message_id text) returns api.inbound_result
language plpgsql volatile security definer set search_path = '' as $$
declare
  m app.inbound_messages;
  v_body text := btrim(coalesce(p_body, ''));
  v_handled text;
  v_visit uuid;
begin
  if p_channel is null or p_channel not in ('sms', 'whatsapp') or p_from is null or p_from !~ '^\+[1-9][0-9]{6,14}$'
     or length(v_body) not between 1 and 1600 or coalesce(p_provider, '') = '' or coalesce(p_provider_message_id, '') = '' then
    raise exception 'invalid_input';
  end if;
  if not exists (select 1 from app.organizations where id = p_org_id) then
    raise exception 'not_found';
  end if;

  select * into m from app.inbound_messages
  where org_id = p_org_id and provider = p_provider and provider_message_id = p_provider_message_id;
  if found then
    -- A replay: the first answer stands.
    return row(m.public_id, m.handled_as, m.matched_contact_id, m.visit_id)::api.inbound_result;
  end if;

  insert into app.inbound_messages (org_id, channel, from_value_e164, to_address, body, provider, provider_message_id,
                                    signature_verified, matched_contact_id)
  values (p_org_id, p_channel::app.notification_channel, p_from, p_to, v_body, p_provider, p_provider_message_id, true,
          (select gc.id from app.guest_contacts gc
           where gc.org_id = p_org_id and gc.channel = 'phone' and gc.value = p_from))
  on conflict (provider, provider_message_id) where provider is not null do nothing
  returning * into m;
  if not found then
    select * into m from app.inbound_messages
    where org_id = p_org_id and provider = p_provider and provider_message_id = p_provider_message_id;
    return row(m.public_id, m.handled_as, m.matched_contact_id, m.visit_id)::api.inbound_result;
  end if;

  -- A WhatsApp reply opens the 24 h customer service window (free-text session messages).
  if m.channel = 'whatsapp' and m.matched_contact_id is not null then
    update app.guest_contacts
    set whatsapp_window_until = greatest(coalesce(whatsapp_window_until, '-infinity'), m.received_at + interval '24 hours')
    where id = m.matched_contact_id and org_id = p_org_id;
  end if;
  v_handled := private.apply_inbound_keyword(m.id);
  if v_handled = 'stored' then
    -- Not a carrier keyword: a queue's join keyword, else (SMS only, the replies are SMS templates) a
    -- two-way command word (C / L), else free text for the sender's one active visit's chat, else
    -- (SMS) the command helper's reply_multiple or hint, else left unhandled.
    v_handled := coalesce(private.apply_inbound_join(m.id),
                          case when m.channel = 'sms' and private.inbound_command_kind(m.body) is not null
                               then private.apply_inbound_command(m.id) end,
                          private.apply_inbound_chat(m.id),
                          case when m.channel = 'sms' then private.apply_inbound_command(m.id) else 'unhandled' end);
  end if;
  select x.id into v_visit from app.visits x
  where x.org_id = p_org_id and x.status in ('expected', 'waiting', 'called', 'serving')
    and (x.contact_id = m.matched_contact_id or (x.contact_id is null and x.guest_phone_e164 = p_from))
    and (m.matched_contact_id is not null or x.contact_id is null)
  order by x.joined_at desc, x.id limit 1;
  update app.inbound_messages set handled_as = v_handled, visit_id = v_visit where id = m.id
  returning * into m;
  return row(m.public_id, m.handled_as, m.matched_contact_id, m.visit_id)::api.inbound_result;
end $$;
comment on function api.process_inbound_message(uuid, text, text, text, text, text, text) is
  'Service role only (provider-webhook): stores an inbound SMS or WhatsApp message once per (provider, message id) and '
  'applies it in the same call: a carrier keyword (stop, start, help), else a queue''s join keyword, else (SMS only) a '
  'two-way command (confirm, leave), else free text into the chat of the sender''s one active visit (chat), else '
  'unhandled; a WhatsApp message from a known contact also opens its 24 h window. A replay returns the first result. '
  'Raises invalid_input for a channel other than sms or whatsapp, bad sender, empty or oversized body, not_found for '
  'an unknown org. Implemented in 3-CG8 (#333), commands in 3-SMS6 (#355), join in 3-SMS7 (#356), WhatsApp in 3-WA3 '
  '(#360), WhatsApp join in 4-BOT1 (#381), chat in #275.';

-- redefines api.staff_send_message from 20261109131248_queue_scope_staff_functions.sql
create or replace function api.staff_send_message(p_visit_id uuid, p_body text, p_idempotency_key uuid)
returns api.chat_message
language plpgsql volatile security definer set search_path = '' as $$
declare
  v app.visits;
  v_body text := btrim(p_body);
  m app.visit_messages;
  v_text text;
  t app.notification_templates;
begin
  select * into v from app.visits where id = p_visit_id;
  if not found or not private.has_queue_access(v.org_id, v.queue_id, 'staff') then
    raise exception 'not_found';
  end if;
  if p_idempotency_key is null or v_body is null or length(v_body) not between 1 and 500 then
    raise exception 'invalid_input';
  end if;
  perform 1 from app.queues where id = v.queue_id for update;
  select * into v from app.visits where id = p_visit_id for update;
  if not private.chat_open(v) then
    raise exception 'illegal_transition' using detail = 'chat is closed for this visit';
  end if;
  -- A guest who texted is answered by the same channel, even when the queue's web chat is off.
  select gm.channel into v_text from app.visit_messages gm
  where gm.visit_id = v.id and gm.sender = 'guest' order by gm.id desc limit 1;
  v_text := case when v_text in ('sms', 'whatsapp') then v_text end;
  if v_text is not null then
    select * into t from private.resolve_template(v.org_id, v.queue_id, 'reply_staff', v_text::app.notification_channel, v.locale);
    if not found then
      v_text := null; -- no way to send it: an ordinary chat message, never one that claims to go by text
    end if;
  end if;
  if v_text is null and not (select q.chat_enabled from app.queues q where q.id = v.queue_id) then
    raise exception 'chat_disabled';
  end if;
  select * into m from app.visit_messages
  where visit_id = v.id and sender = 'staff' and idempotency_key = p_idempotency_key;
  if not found then
    -- By text the answer is tenant text on a (possibly shared) sender: the template rules apply, and
    -- at most 10 text answers per visit per 5 minutes (each one is a paid message that skips quiet hours).
    if v_text is not null and (private.sms_text_problem(v_body) is not null
        or (v_text = 'sms' and (select c.segments from private.sms_compose(v.org_id, v.locale, 'reply_staff', v_body, '{}') c) > 3)) then
      raise exception 'template_guard'
        using detail = coalesce(private.sms_text_problem(v_body), 'segments');
    end if;
    -- A number that opted out (STOP, a manual block, or dead everywhere) gets nothing; staff are told.
    if v_text is not null and exists (
        select 1 from app.suppressions sp
        where sp.channel::text = v_text
          and sp.value = private.notification_address(v_text::app.notification_channel, v.id, coalesce(v.contact_id, v.id), v.org_id)
          and (sp.org_id = v.org_id or sp.reason in ('bounce', 'complaint'))) then
      raise exception 'suppressed';
    end if;
    if v_text is not null and (select count(*) from app.visit_messages
        where visit_id = v.id and sender = 'staff' and channel <> 'web' and created_at > now() - interval '5 minutes') >= 10 then
      raise exception 'rate_limited';
    end if;
    insert into app.visit_messages (org_id, location_id, visit_id, sender, staff_user_id, body, idempotency_key, channel)
    values (v.org_id, v.location_id, v.id, 'staff', (select auth.uid()), v_body, p_idempotency_key, coalesce(v_text, 'web'))
    returning * into m;
    if v_text is not null then
      -- To the visit's own contact, the number the guest texted from; the claim checks consent,
      -- suppression and the WhatsApp window.
      insert into app.notifications (org_id, visit_id, channel, recipient_ref, template_key, template_version,
                                     category, dedupe_key, vars)
      values (v.org_id, v.id, v_text::app.notification_channel, coalesce(v.contact_id, v.id), 'reply_staff', t.version,
              t.category, 'reply_staff:' || m.id, jsonb_build_object('reply', v_body))
      on conflict (dedupe_key) do nothing;
    end if;
    perform private.bump_queue_version(v.queue_id);
  end if;
  return row(m.id, m.visit_id, m.sender, m.body, m.created_at, m.read_at)::api.chat_message;
end $$;

comment on function api.staff_send_message(uuid, text, uuid) is
  'Sends a staff message (1-500 characters) on a visit of the caller''s queues while the visit is open or ended less '
  'than 2 hours ago. When the guest''s latest message came by SMS or WhatsApp the answer is also queued to them by '
  'that channel (reply_staff), even if the queue''s web chat is off. A repeated key returns the first message. Raises '
  'not_found (unknown or foreign visit), invalid_input, chat_disabled, illegal_transition (chat window over), '
  'template_guard (a text answer with a link, contact detail or blocked term, or an SMS over 3 segments; DETAIL says '
  'which), suppressed (the guest''s number opted out), rate_limited (over 10 text answers per visit per 5 minutes). '
  'Implemented in 2B-G3 (#249), text answers in #275.';

notify pgrst, 'reload schema';
