-- Connect S2 (#330): events from connected Stripe accounts. Each is tied to a payment by the account
-- that sent it and the intent it names, never by anything a tenant typed, so an account can only ever
-- affect payments created on that account. The state rules stay in api.apply_payment_event (one owner).
--   * one org per connected account (partial unique index);
--   * api.apply_connect_event resolves the payment by (stripe_account, intent) and delegates;
--   * api.disconnect_payment_account switches payments off for the org when the account revokes access;
--   * api.record_payment_dispute stores a dispute once, visible to managers of the payment's location.

create unique index provider_settings_stripe_account_key on app.provider_settings (stripe_account)
  where stripe_account is not null;

create function api.apply_connect_event(
  p_account text, p_type text, p_object_id text, p_meta_org uuid,
  p_amount_minor bigint, p_customer_id text, p_payment_method_id text
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  p app.payments;
begin
  if p_account is null or p_account !~ '^acct_[A-Za-z0-9]{8,64}$' or coalesce(p_object_id, '') = '' then
    raise exception 'invalid_input';
  end if;
  select * into p from app.payments x
  where x.stripe_account = p_account and x.provider = 'stripe'
    and (x.intent_id = p_object_id or (p_type = 'setup_succeeded' and x.setup_intent_id = p_object_id));
  if not found then return 'unknown_intent'; end if;
  return api.apply_payment_event(p.org_id, 'stripe', p_type, p_object_id, p_meta_org,
                                 p_amount_minor, p_customer_id, p_payment_method_id);
end $$;
comment on function api.apply_connect_event(text, text, text, uuid, bigint, text, text) is
  'Service role only (stripe-connect-webhook, after the signature check and event-id de-duplication): applies one '
  'Stripe outcome sent by a connected account to the payment created on that account with that intent or setup '
  'intent, through api.apply_payment_event. An intent id that belongs to another account is unknown_intent. '
  'Returns applied, ignored, unknown_intent or org_mismatch. Raises invalid_input for a malformed account.';

create function api.disconnect_payment_account(p_account text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  if p_account is null or p_account !~ '^acct_[A-Za-z0-9]{8,64}$' then raise exception 'invalid_input'; end if;
  -- The account stays on the row: payments already made on it keep their account for later refunds and events.
  update app.provider_settings set enabled = false, verified_at = null, version = version + 1, updated_at = now()
  where channel = 'payments' and stripe_account = p_account and enabled;
  get diagnostics n = row_count;
  return n;
end $$;
comment on function api.disconnect_payment_account(text) is
  'Service role only (stripe-connect-webhook): the business revoked access in Stripe, so payments are switched off '
  'for the org that held that account (new paid bookings stop; see private.payments_connected). Returns how many '
  'settings changed; repeating is a no-op (0). Raises invalid_input for a malformed account.';

create table app.payment_disputes (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  location_id uuid not null,
  payment_id uuid not null,
  provider_dispute_id text not null check (length(provider_dispute_id) between 1 and 200),
  amount_minor bigint not null check (amount_minor >= 0),
  -- Stripe's reason and status codes only: never cardholder data.
  reason text check (length(reason) <= 60),
  status text check (length(status) <= 60),
  created_at timestamptz not null default now(),
  foreign key (org_id, location_id) references app.locations (org_id, id),
  foreign key (org_id, payment_id) references app.payments (org_id, id),
  unique (provider_dispute_id)
);
create trigger forbid_org_change before update on app.payment_disputes
  for each row execute function private.forbid_org_change();
create trigger audit_row after insert or update or delete on app.payment_disputes
  for each row execute function private.audit_row();
alter table app.payment_disputes enable row level security;
revoke all on app.payment_disputes from public, anon, authenticated;
grant select on app.payment_disputes to authenticated;
create policy payment_disputes_select on app.payment_disputes for select to authenticated
  using ((select private.has_role(org_id, location_id, 'manager')));
comment on table app.payment_disputes is
  'Chargebacks Stripe reported for a payment, one row per dispute. Written only by api.record_payment_dispute.';

create function api.record_payment_dispute(
  p_account text, p_dispute_id text, p_intent_id text, p_amount_minor bigint, p_reason text, p_status text
) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  p app.payments;
  v_id uuid;
begin
  if p_account is null or p_account !~ '^acct_[A-Za-z0-9]{8,64}$' or coalesce(p_dispute_id, '') = ''
     or coalesce(p_intent_id, '') = '' or coalesce(p_amount_minor, -1) < 0 then
    raise exception 'invalid_input';
  end if;
  select * into p from app.payments x
  where x.stripe_account = p_account and x.provider = 'stripe' and x.intent_id = p_intent_id;
  if not found then return 'unknown_intent'; end if;
  insert into app.payment_disputes (org_id, location_id, payment_id, provider_dispute_id, amount_minor, reason, status)
  values (p.org_id, p.location_id, p.id, p_dispute_id, p_amount_minor, left(p_reason, 60), left(p_status, 60))
  on conflict (provider_dispute_id) do nothing
  returning id into v_id;
  return case when v_id is null then 'duplicate' else 'recorded' end;
end $$;
comment on function api.record_payment_dispute(text, text, text, bigint, text, text) is
  'Service role only (stripe-connect-webhook): stores a dispute Stripe reported for the payment with that intent on '
  'that account, once per dispute id. Returns recorded, duplicate or unknown_intent. The payment''s status is not '
  'changed: the business answers the dispute in Stripe. Raises invalid_input.';

revoke all on function api.apply_connect_event(text, text, text, uuid, bigint, text, text),
  api.disconnect_payment_account(text), api.record_payment_dispute(text, text, text, bigint, text, text)
  from public, anon, authenticated;
grant execute on function api.apply_connect_event(text, text, text, uuid, bigint, text, text),
  api.disconnect_payment_account(text), api.record_payment_dispute(text, text, text, bigint, text, text) to service_role;
