-- Connect S1 (#329): a payment remembers the connected Stripe account it was created on, so every later
-- call (capture, release, refund, no-show fee) goes to the same account even if the org reconnects.
-- The account lives in its own column on the org's payments provider setting, not in the free-form
-- config an org admin can edit: api.set_provider_settings never touches it and no client role can read or
-- write it. Only a later definer function (the connect callback) will set it. No caller, guest or Edge
-- Function chooses it for a payment, and once stamped on a payment it never changes.
--   * null keeps the single-account behaviour (self-host with its own key, local fakes).
--   * an org whose setting names an account but is switched off cannot start new payments: they would
--     otherwise fall through to the platform key.

alter table app.provider_settings add column stripe_account text
  check (stripe_account ~ '^acct_[A-Za-z0-9]{8,64}$');
comment on column app.provider_settings.stripe_account is
  'Connected Stripe account the org takes guest payments on (payments channel). No client grant: written only by definer functions.';

alter table app.payments add column stripe_account text
  check (stripe_account ~ '^acct_[A-Za-z0-9]{8,64}$');
comment on column app.payments.stripe_account is
  'Connected Stripe account the payment was created on (direct charges); null = the deployment''s own Stripe account. Set once by trigger from the org''s payments provider setting.';

create function private.org_payment_account(p_org_id uuid) returns text
language plpgsql stable security definer set search_path = '' as $$
declare
  s app.provider_settings;
begin
  select * into s from app.provider_settings x where x.org_id = p_org_id and x.channel = 'payments';
  if not found or s.stripe_account is null then return null; end if;
  if not s.enabled or s.provider <> 'stripe' then raise exception 'payments_not_connected'; end if;
  return s.stripe_account;
end $$;
comment on function private.org_payment_account(uuid) is
  'The connected Stripe account id stored on the org''s payments setting, or null when none is connected. Raises payments_not_connected when an account is stored but the setting is switched off or no longer the stripe provider.';
revoke all on function private.org_payment_account(uuid) from public, anon, authenticated;

create function private.payment_set_account() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- Whatever the insert supplied is ignored: only the org's setting decides.
  new.stripe_account := private.org_payment_account(new.org_id);
  return new;
end $$;
comment on function private.payment_set_account() is
  'BEFORE INSERT on app.payments: stamps stripe_account from the org''s payments setting.';
revoke all on function private.payment_set_account() from public, anon, authenticated;
create trigger payment_set_account before insert on app.payments
  for each row execute function private.payment_set_account();

create function private.payment_account_immutable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.stripe_account is distinct from old.stripe_account then
    raise exception 'payment_account_immutable';
  end if;
  return new;
end $$;
comment on function private.payment_account_immutable() is
  'BEFORE UPDATE on app.payments: stripe_account never changes once the payment exists.';
create trigger payment_account_immutable before update of stripe_account on app.payments
  for each row execute function private.payment_account_immutable();
