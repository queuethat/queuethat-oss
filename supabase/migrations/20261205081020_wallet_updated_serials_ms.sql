-- W2 (#210): Wallet's passesUpdatedSince tag is whole milliseconds, but pass_updated_at has
-- microseconds, so a row updated at .123456 stayed "newer" than the tag .123 it had just been
-- handed and the device would refresh the same pass forever. Compare at millisecond precision.
-- redefines api.wallet_updated_serials from 20261205080155_wallet_pass_registrations.sql
create or replace function api.wallet_updated_serials(p_device_library_id text, p_since timestamptz)
returns table (serial uuid, updated_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select r.visit_id, date_trunc('milliseconds', r.pass_updated_at)
  from app.pass_registrations r
  where r.device_library_id = p_device_library_id
    and (p_since is null or date_trunc('milliseconds', r.pass_updated_at) > p_since)
  order by r.pass_updated_at, r.id
$$;
comment on function api.wallet_updated_serials(text, timestamptz) is
  'Serial numbers of the passes a Wallet device holds that changed after p_since (all when null), '
  'with when, in whole milliseconds (the precision of Wallet''s update tag). Empty for an unknown '
  'device. Carries no token: the PassKit list call has none, and a serial alone opens nothing. '
  'service_role only.';
