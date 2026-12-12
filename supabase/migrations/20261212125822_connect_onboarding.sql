-- Connect S3a (#331): connecting a business's own Stripe account. The stripe-connect function (ee) runs the
-- OAuth round trip; these are the database steps around it.
--   * api.begin_payment_connect (owner or admin): a one-time state bound to the caller and org, 10 minutes.
--   * api.consume_payment_connect_state / api.save_payment_account / api.refresh_payment_account (service role).
--   * private.ext_payment_connect_refusal: extension hook, null here, so a deployment can refuse connecting.
--   * a payment policy cannot use a currency other than the connected account's default.

create table app.payment_connect_states (
  state_hash bytea primary key,
  org_id uuid not null references app.organizations (id) on delete cascade,
  user_id uuid not null,
  expires_at timestamptz not null
);
alter table app.payment_connect_states enable row level security;
create policy payment_connect_states_select on app.payment_connect_states for select to authenticated using (false);
revoke all on app.payment_connect_states from public, anon, authenticated;
comment on table app.payment_connect_states is
  'One-time OAuth states for connecting a Stripe account (only the hash is kept). No client access: api.begin_payment_connect writes it, api.consume_payment_connect_state spends it.';

create function private.ext_payment_connect_refusal(p_org_id uuid) returns text
language sql stable set search_path = '' as $$ select null::text $$;
revoke execute on function private.ext_payment_connect_refusal(uuid) from public;
comment on function private.ext_payment_connect_refusal(uuid) is
  'Extension hook: a reason to refuse connecting a payments account for p_org_id, or null to allow it. The reason '
  'is a snake_case code of at most 64 characters and reaches the caller as the error of api.begin_payment_connect '
  'and api.save_payment_account. Returns null here.';

create function api.begin_payment_connect(p_org_id uuid) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  v_state text := encode(extensions.gen_random_bytes(24), 'hex');
  v_refusal text;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if not exists (select 1 from app.memberships m where m.user_id = uid and m.org_id = p_org_id) then
    raise exception 'not_found';
  end if;
  if not private.is_org_admin_unrestricted(p_org_id) then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  v_refusal := private.ext_payment_connect_refusal(p_org_id);
  if v_refusal is not null then raise exception '%', left(v_refusal, 64); end if;
  delete from app.payment_connect_states where expires_at < now() or org_id = p_org_id;
  insert into app.payment_connect_states (state_hash, org_id, user_id, expires_at)
  values (extensions.digest(v_state, 'sha256'), p_org_id, uid, now() + interval '10 minutes');
  return v_state;
end $$;
comment on function api.begin_payment_connect(uuid) is
  'Owner or admin: returns a one-time state (valid 10 minutes, bound to the caller and the org; only its hash is '
  'stored) for connecting the org''s Stripe account. Starting again replaces the earlier state. Raises '
  'not_authenticated, not_found for a non-member, permission_denied below admin, or the reason code of '
  'private.ext_payment_connect_refusal.';

create function api.consume_payment_connect_state(p_state text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  st app.payment_connect_states;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  delete from app.payment_connect_states where state_hash = extensions.digest(coalesce(p_state, ''), 'sha256')
  returning * into st;
  -- unknown, expired, used, someone else's, or the caller lost admin rights meanwhile: all answer alike
  if not found or st.expires_at < now() or st.user_id is distinct from uid
     or not private.is_org_admin_unrestricted(st.org_id) then
    raise exception 'not_found';
  end if;
  return st.org_id;
end $$;
comment on function api.consume_payment_connect_state(text) is
  'Owner or admin (called with the user''s own JWT by stripe-connect): spends a one-time state minted for the caller and '
  'returns the org it was minted for. The same role, MFA and org-status rules as api.begin_payment_connect apply. '
  'Raises not_authenticated, or not_found for an unknown, expired, used or foreign state.';

create function api.save_payment_account(p_org_id uuid, p_account text, p_charges_enabled boolean, p_currency text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_refusal text;
begin
  if p_account is null or p_account !~ '^acct_[A-Za-z0-9]{8,64}$' or p_currency !~ '^[a-z]{3}$' then
    raise exception 'invalid_input';
  end if;
  v_refusal := private.ext_payment_connect_refusal(p_org_id);
  if v_refusal is not null then raise exception '%', left(v_refusal, 64); end if;
  begin
    insert into app.provider_settings (org_id, channel, provider, mode, config, stripe_account, enabled, verified_at)
    values (p_org_id, 'payments', 'stripe', 'own',
            jsonb_build_object('charges_enabled', p_charges_enabled, 'currency', p_currency),
            p_account, p_charges_enabled, case when p_charges_enabled then now() end)
    on conflict (org_id, channel) do update
      set provider = 'stripe', mode = 'own', stripe_account = excluded.stripe_account, config = excluded.config,
          enabled = excluded.enabled, verified_at = excluded.verified_at,
          version = app.provider_settings.version + 1, updated_at = now();
  exception when unique_violation then
    raise exception 'account_in_use';
  end;
end $$;

comment on function api.save_payment_account(uuid, text, boolean, text) is
  'Service role only (stripe-connect, after the OAuth exchange): stores the org''s connected Stripe account and switches '
  'payments on when the account can take charges. Reconnecting replaces the account; payments already made keep theirs. '
  'Raises invalid_input, account_in_use (another org holds it) or the reason code of private.ext_payment_connect_refusal.';

create function api.refresh_payment_account(p_account text, p_charges_enabled boolean, p_currency text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  if p_account is null or p_account !~ '^acct_[A-Za-z0-9]{8,64}$' or p_currency !~ '^[a-z]{3}$' then
    raise exception 'invalid_input';
  end if;
  -- After access is revoked Stripe stops sending events for the account, so an update only reaches live connections.
  update app.provider_settings
  set config = config || jsonb_build_object('charges_enabled', p_charges_enabled, 'currency', p_currency),
      enabled = p_charges_enabled,
      verified_at = case when p_charges_enabled then coalesce(verified_at, now()) else null end,
      version = version + 1, updated_at = now()
  where channel = 'payments' and stripe_account = p_account and coalesce((config ->> 'revoked')::boolean, false) is false;
  get diagnostics n = row_count;
  return n;
end $$;
comment on function api.refresh_payment_account(text, boolean, text) is
  'Service role only (stripe-connect-webhook, account.updated): refreshes whether the connected account can take '
  'charges and its default currency. Payments switch off when it cannot and back on when it can again. Returns the '
  'number of settings changed. Raises invalid_input.';

create function api.payment_account_to_disconnect(p_org_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  v text;
begin
  if (select auth.uid()) is null then raise exception 'not_authenticated'; end if;
  if not private.is_org_admin_unrestricted(p_org_id) then
    raise exception 'permission_denied' using errcode = '42501';
  end if;
  select s.stripe_account into v from app.provider_settings s where s.org_id = p_org_id and s.channel = 'payments';
  return v;
end $$;
comment on function api.payment_account_to_disconnect(uuid) is
  'Owner or admin (called with the user''s own JWT by stripe-connect): the org''s connected Stripe account, or null when '
  'none. The same role, MFA and org-status rules as api.begin_payment_connect apply. Raises not_authenticated or permission_denied.';

-- redefines api.disconnect_payment_account from 20261212123744_connect_payment_events.sql
-- Adds a revoked marker, so a late account.updated cannot switch payments back on for a revoked connection.
create or replace function api.disconnect_payment_account(p_account text) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  n int;
begin
  if p_account is null or p_account !~ '^acct_[A-Za-z0-9]{8,64}$' then raise exception 'invalid_input'; end if;
  -- The account stays on the row: payments already made on it keep their account for later refunds and events.
  update app.provider_settings set enabled = false, verified_at = null, version = version + 1, updated_at = now(),
         config = config || '{"revoked": true}'
  where channel = 'payments' and stripe_account = p_account and enabled;
  get diagnostics n = row_count;
  return n;
end $$;
comment on function api.disconnect_payment_account(text) is
  'Service role only (stripe-connect-webhook, stripe-connect): the business revoked access in Stripe, or an admin '
  'disconnected, so payments are switched off for the org that held that account (new paid bookings stop; see '
  'private.payments_connected) and the setting is marked revoked. Returns how many settings changed; repeating is a '
  'no-op (0). Raises invalid_input for a malformed account.';

-- A policy's currency must be the connected account's own, or the charge would be converted by the business's bank.
create function private.payment_policy_currency() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v text;
begin
  if new.mode = 'none' then return new; end if;
  select s.config ->> 'currency' into v from app.provider_settings s
  where s.org_id = new.org_id and s.channel = 'payments' and s.stripe_account is not null;
  if v is not null and new.currency <> v then raise exception 'currency_mismatch'; end if;
  return new;
end $$;
comment on function private.payment_policy_currency() is
  'BEFORE INSERT/UPDATE on app.payment_policies: with a connected Stripe account the policy currency must be the account''s default (currency_mismatch).';
revoke all on function private.payment_policy_currency() from public, anon, authenticated;
create trigger payment_policy_currency before insert or update on app.payment_policies
  for each row execute function private.payment_policy_currency();

revoke all on function api.save_payment_account(uuid, text, boolean, text), api.refresh_payment_account(text, boolean, text)
  from public, anon, authenticated;
grant execute on function api.save_payment_account(uuid, text, boolean, text), api.refresh_payment_account(text, boolean, text) to service_role;
revoke all on function api.begin_payment_connect(uuid), api.consume_payment_connect_state(text), api.payment_account_to_disconnect(uuid)
  from public, anon;
grant execute on function api.begin_payment_connect(uuid), api.consume_payment_connect_state(text), api.payment_account_to_disconnect(uuid)
  to authenticated;
