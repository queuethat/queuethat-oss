-- W1 (#209): Apple Wallet pass registrations. A pass is the guest's visit on their iPhone;
-- Wallet registers the device with our PassKit web service so we can nudge it when the visit
-- changes. Only the Edge Function wallet-pass (service_role) reads or writes any of this.
-- The pass serial number is the visit id; the secret is the visit token the function checks.

create table app.pass_registrations (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  visit_id uuid not null,
  -- Wallet's own opaque device identifier, chosen by the device.
  device_library_id text not null check (device_library_id ~ '^[A-Za-z0-9._-]{8,128}$'),
  -- APNs push token Wallet gave us (hex). Used only with the Pass Type ID certificate.
  push_token text not null check (push_token ~ '^[0-9a-f]{32,200}$'),
  -- Bumped when the visit changed in a way the pass shows; Wallet lists passes by this.
  pass_updated_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  foreign key (org_id, visit_id) references app.visits (org_id, id),
  unique (visit_id, device_library_id)
);
create index pass_registrations_device_idx on app.pass_registrations (device_library_id);

-- RLS on, no policy and no grant: not even staff read a guest's device tokens.
revoke all on app.pass_registrations from public, anon, authenticated;
alter table app.pass_registrations enable row level security;
-- No client policy lets a row through; the wallet-pass function runs as service_role.
create policy pass_registrations_none on app.pass_registrations for select to authenticated using (false);

-- The wallet channel: recipient_ref is pass_registrations.id.
alter type app.notification_channel add value if not exists 'wallet';

------------------------------------------------------------------------------------------------
-- Service-only RPCs for the wallet-pass Edge Function
------------------------------------------------------------------------------------------------

create function api.wallet_pass_serial(p_token text) returns uuid
language plpgsql stable security definer set search_path = '' as $$
begin
  return (private.visit_by_token(p_token)).id;
end $$;
comment on function api.wallet_pass_serial(text) is
  'The Wallet pass serial number (the visit id) for a guest token. Raises not_found as '
  'get_visit_status does. service_role only: the id is never handed to a guest by the database.';

create function api.wallet_register(p_token text, p_device_library_id text, p_push_token text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v app.visits;
begin
  v := private.visit_by_token(p_token);
  if p_device_library_id is null or p_device_library_id !~ '^[A-Za-z0-9._-]{8,128}$'
     or p_push_token is null or p_push_token !~ '^[0-9a-f]{32,200}$' then
    raise exception 'invalid_input';
  end if;
  insert into app.pass_registrations (org_id, visit_id, device_library_id, push_token)
  values (v.org_id, v.id, p_device_library_id, p_push_token)
  on conflict (visit_id, device_library_id) do update set push_token = excluded.push_token;
  -- A visit has a few devices at most; keep the newest five so a token can't grow the table.
  delete from app.pass_registrations r
  where r.visit_id = v.id and r.id not in (
    select k.id from app.pass_registrations k where k.visit_id = v.id
    order by k.created_at desc, k.id desc limit 5);
end $$;
comment on function api.wallet_register(text, text, text) is
  'Records that a Wallet device holds the token''s pass and can be pushed at the given APNs '
  'token. Repeating it for the same device only refreshes the token; a visit keeps its five '
  'newest devices. Raises not_found as get_visit_status does, invalid_input for a malformed '
  'device id or token. service_role only.';

create function api.wallet_unregister(p_token text, p_device_library_id text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v app.visits;
begin
  v := private.visit_by_token(p_token);
  delete from app.pass_registrations r
  where r.visit_id = v.id and r.device_library_id = p_device_library_id;
end $$;
comment on function api.wallet_unregister(text, text) is
  'Forgets a Wallet device for the token''s visit. Unknown devices are a no-op. Raises '
  'not_found as get_visit_status does. service_role only.';

create function api.wallet_updated_serials(p_device_library_id text, p_since timestamptz)
returns table (serial uuid, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.visit_id, r.pass_updated_at
  from app.pass_registrations r
  where r.device_library_id = p_device_library_id
    and (p_since is null or r.pass_updated_at > p_since)
  order by r.pass_updated_at, r.id
$$;
comment on function api.wallet_updated_serials(text, timestamptz) is
  'Serial numbers of the passes a Wallet device holds that changed after p_since (all when null), '
  'with when. Empty for an unknown device. Carries no token: the PassKit list call has none, and '
  'a serial alone opens nothing. service_role only.';

revoke all on function
  api.wallet_pass_serial(text), api.wallet_register(text, text, text),
  api.wallet_unregister(text, text), api.wallet_updated_serials(text, timestamptz)
from public, anon, authenticated;
grant execute on function
  api.wallet_pass_serial(text), api.wallet_register(text, text, text),
  api.wallet_unregister(text, text), api.wallet_updated_serials(text, timestamptz)
to service_role;
