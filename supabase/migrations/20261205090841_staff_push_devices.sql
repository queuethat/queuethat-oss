-- Lane P, P1 (staff push): who is registered to receive staff alerts, and what each member wants.
-- Two tables, three RPCs. Nothing sends yet: P2 enqueues and P3 delivers.
--
-- Alternatives for the send path (interface rule 7):
--   (A) chosen: staff alerts ride the existing outbox (app.notifications), with recipient_ref = a
--       device id and a new `apns` channel value for iOS. One dispatcher, one retry and
--       dead-letter story, one place that decides relevance and quiet hours.
--   (B) rejected: a separate staff outbox. It would need its own dispatcher, retry and lease logic
--       and a second report path, to carry rows that differ from guest rows only by recipient.
--
-- Why new public RPCs (rule 1): registering a device is a member action on a table no existing
-- function owns. They sit with api.set_my_presence and api.set_my_name in the member interface.

alter type app.notification_channel add value if not exists 'apns';

create table app.staff_push_devices (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  user_id uuid not null,
  -- null = every location the member works at
  location_id uuid,
  platform text not null check (platform in ('web', 'ios')),
  -- iOS: the APNs device token (hex). Web: the push service URL plus its two keys.
  token text,
  endpoint text,
  p256dh text,
  auth text,
  -- One physical device or browser is one row, whoever registered it last.
  device_key text generated always as (coalesce(token, endpoint)) stored,
  app_version text check (length(app_version) <= 40),
  last_seen timestamptz not null default now(),
  disabled_at timestamptz,
  created_at timestamptz not null default now(),
  check ((platform = 'ios' and token is not null and endpoint is null and p256dh is null and auth is null)
      or (platform = 'web' and token is null and endpoint is not null and p256dh is not null and auth is not null)),
  foreign key (org_id, user_id) references app.memberships (org_id, user_id) on delete cascade,
  foreign key (org_id, location_id) references app.locations (org_id, id) on delete cascade,
  unique (platform, device_key)
);
create index staff_push_devices_user_idx on app.staff_push_devices (org_id, user_id) where disabled_at is null;
comment on table app.staff_push_devices is
  'Browsers and phones a member receives staff alerts on. A device belongs to one member at a time: '
  'registering it again as someone else moves it. Written only by api.register_staff_device, '
  'api.unregister_staff_device and the dispatcher''s dead-token handling; the member reads their own rows.';

create trigger forbid_org_change before update on app.staff_push_devices
  for each row execute function private.forbid_org_change();

create table app.staff_alert_prefs (
  org_id uuid not null,
  user_id uuid not null,
  types text[] not null default '{joined,arrived,replied}'
    check (types <@ array['joined', 'arrived', 'replied']),
  scope text not null default 'assigned_or_unassigned'
    check (scope in ('assigned_or_unassigned', 'all')),
  updated_at timestamptz not null default now(),
  primary key (org_id, user_id),
  foreign key (org_id, user_id) references app.memberships (org_id, user_id) on delete cascade
);
comment on table app.staff_alert_prefs is
  'Which staff alerts a member wants and for whose guests. No row means all three kinds for guests '
  'who are unassigned or assigned to the member. Written only by api.set_staff_alert_prefs.';

create trigger forbid_org_change before update on app.staff_alert_prefs
  for each row execute function private.forbid_org_change();
create trigger touch_updated_at before update on app.staff_alert_prefs
  for each row execute function private.touch_updated_at();

alter table app.staff_push_devices enable row level security;
alter table app.staff_alert_prefs enable row level security;
revoke all on app.staff_push_devices, app.staff_alert_prefs from public, anon, authenticated;
grant select on app.staff_push_devices, app.staff_alert_prefs to authenticated;
-- A member reads their own rows only; a manager has no business with someone else's device token.
create policy staff_push_devices_select on app.staff_push_devices for select to authenticated
  using (user_id = (select auth.uid()) and (select private.has_role(org_id, null, 'staff')));
create policy staff_alert_prefs_select on app.staff_alert_prefs for select to authenticated
  using (user_id = (select auth.uid()) and (select private.has_role(org_id, null, 'staff')));

create function api.register_staff_device(
  p_org_id uuid,
  p_platform text,
  p_token text default null,
  p_endpoint text default null,
  p_p256dh text default null,
  p_auth text default null,
  p_location_id uuid default null,
  p_app_version text default null
) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  v_p256dh text := rtrim(p_p256dh, '=');
  v_auth text := rtrim(p_auth, '=');
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  -- A shared counter tablet signs in as one account and members take turns on it with a PIN.
  -- Alerts follow a person, so an operator token cannot register a device.
  if (private.operator_session()).id is not null then raise exception 'permission_denied' using errcode = '42501'; end if;
  if not private.has_role(p_org_id, null, 'staff')
     or not exists (select 1 from app.memberships m where m.org_id = p_org_id and m.user_id = uid) then
    raise exception 'not_found';
  end if;
  if p_location_id is not null and not exists (
       select 1 from app.locations l where l.id = p_location_id and l.org_id = p_org_id) then
    raise exception 'not_found';
  end if;
  if p_platform = 'ios' then
    if p_token is null or p_token !~ '^[0-9a-f]{64,200}$' or p_endpoint is not null
       or p_p256dh is not null or p_auth is not null then
      raise exception 'invalid_input';
    end if;
  elsif p_platform = 'web' then
    if not private.is_push_endpoint(p_endpoint) or v_p256dh !~ '^[A-Za-z0-9_-]{87}$'
       or v_auth !~ '^[A-Za-z0-9_-]{22}$' or p_token is not null then
      raise exception 'invalid_input';
    end if;
  else
    raise exception 'invalid_input';
  end if;

  -- The same device registering again, as the same or another member, is one row: it moves.
  insert into app.staff_push_devices as d
    (org_id, user_id, location_id, platform, token, endpoint, p256dh, auth, app_version)
  values (p_org_id, uid, p_location_id, p_platform, p_token, p_endpoint, v_p256dh, v_auth, p_app_version)
  on conflict (platform, device_key) do update
    set org_id = excluded.org_id, user_id = excluded.user_id, location_id = excluded.location_id,
        p256dh = excluded.p256dh, auth = excluded.auth, app_version = excluded.app_version,
        last_seen = now(), disabled_at = null;

  -- One member has a handful of devices at most; keep the five most recent so this cannot grow.
  delete from app.staff_push_devices d
  where d.org_id = p_org_id and d.user_id = uid and d.id not in (
    select k.id from app.staff_push_devices k where k.org_id = p_org_id and k.user_id = uid
    order by k.last_seen desc, k.id desc limit 5);
end $$;
comment on function api.register_staff_device(uuid, text, text, text, text, text, uuid, text) is
  'Registers or refreshes the caller''s device for staff alerts. p_platform is ios (p_token, the APNs '
  'token in hex) or web (p_endpoint, p_p256dh, p_auth from a PushSubscription on a known push '
  'service). p_location_id limits the device to one location; null means all the member''s '
  'locations. A device belongs to one member: registering it moves it from whoever held it, which is '
  'what keeps a handed-over phone from alerting its previous owner. Keeps the five most recent '
  'devices per member. Staff of the org. Refused under an operator token (permission_denied). '
  'Raises not_authenticated, not_found (not a member, or a foreign location), invalid_input. '
  'Idempotent.';

create function api.unregister_staff_device(p_platform text, p_key text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'not_authenticated'; end if;
  -- Own devices only; an unknown key, or one that moved to someone else, changes nothing.
  delete from app.staff_push_devices d
  where d.user_id = (select auth.uid()) and d.platform = p_platform and d.device_key = p_key;
end $$;
comment on function api.unregister_staff_device(text, text) is
  'Stops staff alerts to the caller''s own device: p_key is the APNs token (ios) or the push '
  'endpoint (web). Allowed under an operator token so signing out and switching operator can always '
  'clean up. A key that is unknown or belongs to another member changes nothing. Raises '
  'not_authenticated. Idempotent.';

create function api.set_staff_alert_prefs(p_org_id uuid, p_types text[], p_scope text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if (private.operator_session()).id is not null then raise exception 'permission_denied' using errcode = '42501'; end if;
  if not private.has_role(p_org_id, null, 'staff')
     or not exists (select 1 from app.memberships m where m.org_id = p_org_id and m.user_id = uid) then
    raise exception 'not_found';
  end if;
  if p_types is null or not (p_types <@ array['joined', 'arrived', 'replied'])
     or p_scope is null or p_scope not in ('assigned_or_unassigned', 'all') then
    raise exception 'invalid_input';
  end if;
  insert into app.staff_alert_prefs as p (org_id, user_id, types, scope)
  values (p_org_id, uid, (select coalesce(array_agg(distinct t order by t), '{}') from unnest(p_types) t), p_scope)
  on conflict (org_id, user_id) do update set types = excluded.types, scope = excluded.scope;
end $$;
comment on function api.set_staff_alert_prefs(uuid, text[], text) is
  'Sets which staff alerts the caller receives (any of joined, arrived, replied; empty turns them '
  'all off) and for whose guests: assigned_or_unassigned (guests nobody is assigned to, or assigned '
  'to the caller) or all. Staff of the org. Refused under an operator token (permission_denied). '
  'Raises not_authenticated, not_found, invalid_input. Idempotent.';

revoke all on function api.register_staff_device(uuid, text, text, text, text, text, uuid, text) from public, anon;
revoke all on function api.unregister_staff_device(text, text) from public, anon;
revoke all on function api.set_staff_alert_prefs(uuid, text[], text) from public, anon;
grant execute on function api.register_staff_device(uuid, text, text, text, text, text, uuid, text) to authenticated, service_role;
grant execute on function api.unregister_staff_device(text, text) to authenticated, service_role;
grant execute on function api.set_staff_alert_prefs(uuid, text[], text) to authenticated, service_role;
notify pgrst, 'reload schema';
