-- #282 (ADR 0014) stage 2: calendar connections, OAuth hand-off, write-back and push bookkeeping.
--
-- A member connects their own Google or Microsoft 365 calendar. The refresh token is a Vault secret;
-- app.calendar_connections holds its id, never the token, and members read their own row's
-- non-secret columns only. The ee Edge Functions (calendar-oauth, calendar-sync, calendar-push) call
-- the service-role RPCs below; the SPA calls begin/update/disconnect with the member's JWT.
--
-- Busy time lands in app.staff_busy (source_id = the connection), so the slot engine needs nothing
-- new. Write-back is one row per (connection, appointment) in app.calendar_events: a trigger marks it
-- pending when the booking changes; the worker reads the booking's current state and creates, moves
-- or deletes the event. Only "first name · service" and the time leave QueueThat (private.calendar_event_title).
--
-- Alternatives (interface rule 7): (a) reuse app.provider_settings / integration_oauth_states (one
-- connection per org and channel; a calendar is per member and per provider, so every RPC would need
-- a second key and the Square/HubSpot paths would change); (b) per-member tables with their own
-- one-time state, as here (chosen). For write-back: (a) a job row per change, (b) one row per booking
-- and connection that the worker reconciles to the booking's current state (chosen: retries and
-- reordered changes can never leave a stale event, and there is nothing to dedupe).

create type app.calendar_provider as enum ('google', 'microsoft');
grant usage on type app.calendar_provider to authenticated, service_role;

create table app.calendar_connections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  user_id uuid not null,
  provider app.calendar_provider not null,
  status text not null default 'active' check (status in ('active', 'reauth_required')),
  -- 'primary' is the account's main calendar at either provider
  busy_calendar_ids text[] not null default '{primary}'
    check (cardinality(busy_calendar_ids) <= 20 and array_position(busy_calendar_ids, null) is null),
  write_events boolean not null default true,
  refresh_secret_id uuid,
  sync_due_at timestamptz not null default now(),
  locked_until timestamptz,
  lease_id uuid,
  last_synced_at timestamptz,
  error_code text check (length(error_code) <= 64),
  created_at timestamptz not null default now(),
  unique (org_id, user_id, provider),
  unique (org_id, id),
  foreign key (org_id, user_id) references app.memberships (org_id, user_id) on delete cascade
);
create index calendar_connections_due_idx on app.calendar_connections (sync_due_at) where status = 'active';
comment on table app.calendar_connections is
  'A member''s connected Google or Microsoft calendar (#282). The refresh token is in Vault (refresh_secret_id); '
  'members read their own row without it. Written only through the calendar RPCs.';

alter table app.calendar_connections enable row level security;
create policy calendar_connections_select on app.calendar_connections for select to authenticated
  using (user_id = (select auth.uid()));
revoke all on app.calendar_connections from authenticated;
grant select (id, org_id, user_id, provider, status, busy_calendar_ids, write_events, last_synced_at, error_code, created_at)
  on app.calendar_connections to authenticated;
grant all on app.calendar_connections to service_role;
create trigger forbid_org_change before update on app.calendar_connections
  for each row execute function private.forbid_org_change();
create trigger plan_feature before insert on app.calendar_connections
  for each row execute function private.enforce_feature('feature.integrations');

-- Push channels (Google events.watch, Graph subscriptions), one per busy calendar.
create table app.calendar_watches (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  connection_id uuid not null,
  calendar_id text not null check (length(calendar_id) <= 1024),
  channel_id text not null unique check (length(channel_id) <= 256),
  resource_id text check (length(resource_id) <= 1024),
  token_hash bytea not null,
  expires_at timestamptz not null,
  unique (connection_id, calendar_id),
  foreign key (org_id, connection_id) references app.calendar_connections (org_id, id) on delete cascade
);
alter table app.calendar_watches enable row level security;
create policy calendar_watches_select on app.calendar_watches for select to authenticated using (false);
revoke all on app.calendar_watches from authenticated;
grant all on app.calendar_watches to service_role;

-- Write-back state: one row per booking and connection.
create table app.calendar_events (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null,
  connection_id uuid not null,
  appointment_id uuid not null,
  external_id text check (length(external_id) <= 1024),
  status text not null default 'pending' check (status in ('pending', 'synced', 'dead')),
  attempts int not null default 0,
  next_attempt_at timestamptz not null default now(),
  locked_until timestamptz,
  lease_id uuid,
  error text check (length(error) <= 200),
  updated_at timestamptz not null default now(),
  unique (connection_id, appointment_id),
  foreign key (org_id, connection_id) references app.calendar_connections (org_id, id) on delete cascade,
  foreign key (org_id, appointment_id) references app.appointments (org_id, id) on delete cascade
);
create index calendar_events_due_idx on app.calendar_events (next_attempt_at) where status = 'pending';
alter table app.calendar_events enable row level security;
create policy calendar_events_select on app.calendar_events for select to authenticated using (false);
revoke all on app.calendar_events from authenticated;
grant all on app.calendar_events to service_role;

create table app.calendar_oauth_states (
  state_hash bytea primary key,
  org_id uuid not null references app.organizations (id) on delete cascade,
  user_id uuid not null,
  provider app.calendar_provider not null,
  expires_at timestamptz not null
);
alter table app.calendar_oauth_states enable row level security;
create policy calendar_oauth_states_select on app.calendar_oauth_states for select to authenticated using (false);
revoke all on app.calendar_oauth_states from public, anon, authenticated;
grant all on app.calendar_oauth_states to service_role;

-- A deleted connection (disconnect, leaving the org, org purge) takes its token and busy time with it.
create function private.drop_calendar_connection() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.refresh_secret_id;
  delete from app.staff_busy where source_id = old.id;
  return old;
end $$;
revoke all on function private.drop_calendar_connection() from public, anon, authenticated;
create trigger drop_calendar_connection before delete on app.calendar_connections
  for each row execute function private.drop_calendar_connection();

create function private.kick_calendar_sync() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_url text;
  v_key text;
begin
  if current_setting('app.calendar_kicked', true) = 'on' then return; end if;
  select s.decrypted_secret into v_url from vault.decrypted_secrets s where s.name = 'calendar_sync_url';
  if v_url is null then return; end if;
  select s.decrypted_secret into v_key from vault.decrypted_secrets s where s.name = 'dispatcher_key';
  perform net.http_post(url := v_url, body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' || coalesce(v_key, '')));
  perform set_config('app.calendar_kicked', 'on', true);
exception when others then
  raise warning 'kick_calendar_sync failed: %', sqlerrm;
end $$;
revoke all on function private.kick_calendar_sync() from public, anon, authenticated;
comment on function private.kick_calendar_sync() is
  'Asks pg_net to POST to the calendar-sync function after commit (vault secrets calendar_sync_url and '
  'dispatcher_key), once per transaction. Does nothing without the URL. Never raises.';

-- A booking change marks its write-back row pending for the connected member (and for the member it left).
create function private.mark_calendar_events() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  insert into app.calendar_events (org_id, connection_id, appointment_id)
  select c.org_id, c.id, new.id from app.calendar_connections c
  where c.org_id = new.org_id and c.user_id = new.staff_user_id and c.status = 'active' and c.write_events
  on conflict (connection_id, appointment_id)
    -- clearing the lease voids a report from a worker that read the booking before this change
    do update set status = 'pending', attempts = 0, next_attempt_at = now(), error = null, lease_id = null, updated_at = now();
  if tg_op = 'UPDATE' then
    update app.calendar_events e set status = 'pending', attempts = 0, next_attempt_at = now(), error = null, lease_id = null,
                                     updated_at = now()
    where e.appointment_id = new.id and e.external_id is not null
      and e.connection_id not in (select c.id from app.calendar_connections c
                                  where c.org_id = new.org_id and c.user_id = new.staff_user_id);
  end if;
  if exists (select 1 from app.calendar_events e where e.appointment_id = new.id and e.status = 'pending') then
    perform private.kick_calendar_sync();
  end if;
  return null;
end $$;
revoke all on function private.mark_calendar_events() from public, anon, authenticated;
create trigger mark_calendar_events after insert on app.appointments
  for each row when (new.staff_user_id is not null) execute function private.mark_calendar_events();
create trigger mark_calendar_events_update after update of starts_at, ends_at, status, staff_user_id, service_id, guest_name
  on app.appointments for each row
  when ((old.starts_at, old.ends_at, old.status, old.staff_user_id, old.service_id, old.guest_name)
        is distinct from (new.starts_at, new.ends_at, new.status, new.staff_user_id, new.service_id, new.guest_name))
  execute function private.mark_calendar_events();

-- The only text QueueThat writes into an outside calendar.
create function private.calendar_event_title(p_guest_name text, p_service_name text) returns text
language sql immutable set search_path = '' as $$
  select left(
    concat_ws(' · ',
      -- the first word, unless it looks like contact data (an address or a run of digits)
      nullif((select case when w ~ '[@]|[0-9]{4}' then '' else left(w, 30) end
              from (select regexp_replace(split_part(btrim(regexp_replace(
                             regexp_replace(coalesce(p_guest_name, ''), '[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]', '', 'g'),
                             '[[:space:][:cntrl:]]+', ' ', 'g')), ' ', 1), '[<>]', '', 'g') as w) x), ''),
      nullif(left(regexp_replace(btrim(coalesce(p_service_name, '')), '[[:cntrl:]<>\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]', '', 'g'), 60), '')),
    100)
$$;
revoke all on function private.calendar_event_title(text, text) from public, anon, authenticated;
comment on function private.calendar_event_title(text, text) is
  'The title of a booking''s event in an outside calendar: the guest''s first name and the service, control, '
  'invisible and direction-changing characters and angle brackets removed, at most 100 characters. A first word '
  'that looks like contact data (contains @ or four digits in a row) is left out. Never contact data (I-13).';

------------------------------------------------------------------------------------------------
-- Member RPCs (signed-in SPA)
------------------------------------------------------------------------------------------------

create function api.begin_calendar_connect(p_org_id uuid, p_provider app.calendar_provider) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  v_state text;
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  if p_provider is null then raise exception 'invalid_input'; end if;
  -- the provider leads the state so the Edge Function knows whose token endpoint to call before spending it
  v_state := p_provider::text || '.' || encode(extensions.gen_random_bytes(24), 'hex');
  if not exists (select 1 from app.memberships m where m.user_id = uid and m.org_id = p_org_id) then
    raise exception 'not_found';
  end if;
  if not private.entitled(p_org_id, 'feature.integrations') then
    raise exception 'feature_not_in_plan' using detail = 'feature.integrations';
  end if;
  delete from app.calendar_oauth_states
  where expires_at < now() or (org_id = p_org_id and user_id = uid and provider = p_provider);
  insert into app.calendar_oauth_states (state_hash, org_id, user_id, provider, expires_at)
  values (extensions.digest(v_state, 'sha256'), p_org_id, uid, p_provider, now() + interval '10 minutes');
  return v_state;
end $$;
comment on function api.begin_calendar_connect(uuid, app.calendar_provider) is
  'Any member: returns a one-time OAuth state (`<provider>.<random hex>`) for connecting the caller''s own calendar '
  'at p_provider (valid 10 minutes, bound to the caller, the org and the provider; only its hash is stored). Starting again '
  'replaces the earlier state. Raises not_authenticated, not_found for a non-member, feature_not_in_plan, invalid_input.';

create function api.update_calendar_connection(p_id uuid, p_busy_calendar_ids text[], p_write_events boolean)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare c app.calendar_connections;
begin
  select * into c from app.calendar_connections where id = p_id and user_id = (select auth.uid()) for update;
  if not found then raise exception 'not_found'; end if;
  if p_busy_calendar_ids is not null and (cardinality(p_busy_calendar_ids) > 20
     or exists (select 1 from unnest(p_busy_calendar_ids) x where x is null or length(x) not between 1 and 1024)) then
    raise exception 'invalid_input';
  end if;
  -- channels of calendars no longer chosen stop counting (a late push for one is ignored)
  if p_busy_calendar_ids is not null then
    delete from app.calendar_watches where connection_id = c.id and calendar_id <> all (p_busy_calendar_ids);
  end if;
  update app.calendar_connections
  set busy_calendar_ids = coalesce(p_busy_calendar_ids, busy_calendar_ids),
      write_events = coalesce(p_write_events, write_events), sync_due_at = now()
  where id = c.id;
  -- turning writing off takes QueueThat's events back out of the calendar
  if p_write_events is false and c.write_events then
    update app.calendar_events set status = 'pending', attempts = 0, next_attempt_at = now(), lease_id = null, updated_at = now()
    where connection_id = c.id and external_id is not null;
  end if;
  perform private.kick_calendar_sync();
end $$;
comment on function api.update_calendar_connection(uuid, text[], boolean) is
  'The caller''s own connection: which calendars count as busy (null keeps them; at most 20 ids) and whether '
  'bookings are written to the calendar (null keeps it; turning it off removes the events written). Syncs soon. '
  'Raises not_found (also for someone else''s connection), invalid_input.';

create function api.disconnect_calendar(p_id uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  delete from app.calendar_connections where id = p_id and user_id = (select auth.uid());
end $$;
comment on function api.disconnect_calendar(uuid) is
  'Deletes the caller''s own connection: its Vault token, busy time, push channels and write-back rows. '
  'Bookings stop being written at once. Events already written stay in the calendar. A repeat or someone '
  'else''s id does nothing.';

------------------------------------------------------------------------------------------------
-- Service-role RPCs (ee Edge Functions)
------------------------------------------------------------------------------------------------

create function api.finish_calendar_connect(p_state text, p_user_id uuid, p_refresh_token text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  st app.calendar_oauth_states;
  c app.calendar_connections;
begin
  delete from app.calendar_oauth_states where state_hash = extensions.digest(coalesce(p_state, ''), 'sha256')
  returning * into st;
  if not found or st.expires_at < now() or st.user_id is distinct from p_user_id then
    raise exception 'not_found';
  end if;
  if p_refresh_token is null or length(p_refresh_token) not between 1 and 4096 then raise exception 'invalid_input'; end if;
  insert into app.calendar_connections (org_id, user_id, provider)
  values (st.org_id, st.user_id, st.provider)
  on conflict (org_id, user_id, provider) do update
    set status = 'active', error_code = null, sync_due_at = now(), lease_id = null, locked_until = null
  returning * into c;
  if c.refresh_secret_id is null then
    update app.calendar_connections
    set refresh_secret_id = vault.create_secret(p_refresh_token, 'calendar:' || c.id)
    where id = c.id;
  else
    perform vault.update_secret(c.refresh_secret_id, p_refresh_token);
  end if;
  perform private.kick_calendar_sync();
  return c.id;
end $$;
comment on function api.finish_calendar_connect(text, uuid, text) is
  'Service role only: spends a one-time state for the user the Edge Function authenticated and stores the '
  'refresh token in Vault for that member, org and provider (a reconnect replaces it and clears reauth_required). '
  'Returns the connection id. Raises not_found (unknown, expired, used or foreign state), invalid_input, '
  'feature_not_in_plan.';

create function api.calendar_credentials(p_id uuid, p_user_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('id', c.id, 'provider', c.provider, 'refresh_token', d.decrypted_secret,
           -- the same member has this provider connected in another org (maybe the same account): do not revoke
           'shared', exists (select 1 from app.calendar_connections o where o.user_id = c.user_id
                             and o.provider = c.provider and o.id <> c.id),
           'watches', coalesce((select jsonb_agg(jsonb_build_object('channel_id', w.channel_id, 'resource_id', w.resource_id))
                                from app.calendar_watches w where w.connection_id = c.id), '[]'))
  from app.calendar_connections c left join vault.decrypted_secrets d on d.id = c.refresh_secret_id
  where c.id = p_id and c.user_id = p_user_id
$$;
comment on function api.calendar_credentials(uuid, uuid) is
  'Service role only: the decrypted refresh token and push channels of p_user_id''s own connection, for '
  'listing calendars or revoking before a disconnect (`shared`: the member has the same provider connected in '
  'another org, so the grant must not be revoked); null for another member''s or an unknown connection.';

create function api.claim_calendar_work(p_limit int, p_lease_seconds int) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_lease interval := make_interval(secs => least(greatest(coalesce(p_lease_seconds, 60), 10), 600));
  v_limit int := least(greatest(coalesce(p_limit, 10), 1), 100);
  v_syncs jsonb;
  v_events jsonb;
begin
  with due as (
    select c.id from app.calendar_connections c
    join app.organizations o on o.id = c.org_id
    where c.status = 'active' and c.refresh_secret_id is not null
      and o.status = 'active' and private.entitled(c.org_id, 'feature.integrations')
      and (c.locked_until is null or c.locked_until < now())
      and (c.sync_due_at <= now()
           or exists (select 1 from app.calendar_watches w where w.connection_id = c.id and w.expires_at < now() + interval '1 day'))
    -- a channel renewal must not wait for the 15-minute sync, but must not spin either: one try per lease
    order by c.sync_due_at limit v_limit for update of c skip locked
  ), leased as (
    update app.calendar_connections c set locked_until = now() + v_lease, lease_id = gen_random_uuid()
    from due where c.id = due.id returning c.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'lease', l.lease_id, 'org_id', l.org_id, 'provider', l.provider, 'busy_calendar_ids', to_jsonb(l.busy_calendar_ids),
           'refresh_token', d.decrypted_secret,
           'watches', coalesce((select jsonb_agg(jsonb_build_object('calendar_id', w.calendar_id, 'channel_id', w.channel_id,
                                  'resource_id', w.resource_id, 'expires_at', w.expires_at))
                                from app.calendar_watches w where w.connection_id = l.id), '[]'))), '[]')
    into v_syncs
  from leased l join vault.decrypted_secrets d on d.id = l.refresh_secret_id;

  with due as (
    select e.id from app.calendar_events e join app.calendar_connections c on c.id = e.connection_id
    where e.status = 'pending' and e.next_attempt_at <= now() and (e.locked_until is null or e.locked_until < now())
      and c.status = 'active' and c.refresh_secret_id is not null
      and exists (select 1 from app.organizations o where o.id = c.org_id and o.status = 'active')
      and private.entitled(c.org_id, 'feature.integrations')
    order by e.next_attempt_at limit v_limit for update of e skip locked
  ), leased as (
    update app.calendar_events e set locked_until = now() + v_lease, lease_id = gen_random_uuid()
    from due where e.id = due.id returning e.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'lease', l.lease_id, 'connection_id', c.id, 'provider', c.provider, 'refresh_token', d.decrypted_secret,
           'appointment_id', a.id, 'external_id', l.external_id,
           -- write when the booking is live, its person holds this connection and writing is on; else remove
           'event', case when a.status in ('booked', 'checked_in') and a.staff_user_id = c.user_id and c.write_events
                         then jsonb_build_object('title', private.calendar_event_title(a.guest_name, s.name),
                                                 'starts_at', a.starts_at, 'ends_at', a.ends_at) end)), '[]')
    into v_events
  from leased l join app.calendar_connections c on c.id = l.connection_id
  join vault.decrypted_secrets d on d.id = c.refresh_secret_id
  join app.appointments a on a.id = l.appointment_id
  join app.services s on s.id = a.service_id;

  return jsonb_build_object('syncs', v_syncs, 'events', v_events);
end $$;
comment on function api.claim_calendar_work(int, int) is
  'Service role only: leases (each row carries its `lease` id for the report) up to p_limit connections due for a busy-time sync or a push-channel renewal and up '
  'to p_limit pending write-back rows, with the decrypted refresh token. An event with `event` null must be '
  'removed from the calendar; otherwise it holds the only data to write (title, start, end). Concurrent workers '
  'never get the same row. Secrets must stay in function memory for one invocation.';

create function api.report_calendar_sync(p_id uuid, p_result jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  c app.calendar_connections;
  v_ranges tstzrange[];
begin
  select * into c from app.calendar_connections where id = p_id for update;
  -- a worker whose lease was taken over (or a reconnect since) changes nothing
  if not found or c.lease_id is distinct from (p_result ->> 'lease')::uuid then return; end if;
  if p_result ->> 'refresh_token' is not null and length(p_result ->> 'refresh_token') between 1 and 4096 then
    perform vault.update_secret(c.refresh_secret_id, p_result ->> 'refresh_token');
  end if;
  case p_result ->> 'status'
  when 'ok' then
    if c.status <> 'active' then return; end if;
    select array_agg(tstzrange((r ->> 0)::timestamptz, (r ->> 1)::timestamptz))
      into v_ranges
    from jsonb_array_elements(coalesce(p_result -> 'busy', '[]')) r
    where (r ->> 0)::timestamptz < (r ->> 1)::timestamptz;
    perform private.replace_staff_busy(c.org_id, c.user_id, c.id, coalesce(v_ranges, '{}'));
    update app.calendar_connections
    set last_synced_at = now(), error_code = null, lease_id = null, sync_due_at = now() + interval '15 minutes',
        -- a channel the worker could not renew is tried again with the next sync, not every minute
        locked_until = case when exists (select 1 from app.calendar_watches w where w.connection_id = c.id
                                         and w.expires_at < now() + interval '1 day') then now() + interval '15 minutes' end
    where id = c.id;
  when 'reauth' then
    -- AC5: the token no longer works: booking falls back to QueueThat's own availability
    perform private.replace_staff_busy(c.org_id, c.user_id, c.id, '{}');
    update app.calendar_connections
    set status = 'reauth_required', error_code = left(p_result ->> 'error', 64), locked_until = null, lease_id = null
    where id = c.id;
  else
    update app.calendar_connections
    set error_code = left(coalesce(p_result ->> 'error', 'error'), 64), locked_until = now() + interval '5 minutes', lease_id = null,
        sync_due_at = now() + interval '5 minutes'
    where id = c.id;
  end case;
end $$;
comment on function api.report_calendar_sync(uuid, jsonb) is
  'Service role only: records a busy-time sync under the lease claim_calendar_work gave it ({lease, ...}; a stale '
  'lease changes nothing). {status: ok, busy: [[start, end], ...]} replaces the member''s '
  'busy time from this connection; {status: reauth, error} marks the connection reauth_required and clears its '
  'busy time (booking falls back to QueueThat availability; writes stop); anything else keeps the busy time and '
  'retries in 5 minutes. A rotated refresh_token is stored in Vault. An unknown connection does nothing.';

create function api.report_calendar_event(p_id uuid, p_result jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare e app.calendar_events;
begin
  select * into e from app.calendar_events where id = p_id for update;
  if not found or e.lease_id is distinct from (p_result ->> 'lease')::uuid then return; end if;
  if p_result ->> 'status' = 'ok' then
    -- a change while the worker ran leaves the row pending (updated_at moved past the lease start)
    update app.calendar_events
    set external_id = nullif(left(p_result ->> 'external_id', 1024), ''), locked_until = null, lease_id = null, error = null,
        status = 'synced'
    where id = e.id;
  else
    update app.calendar_events
    set attempts = e.attempts + 1, locked_until = null, lease_id = null, error = left(p_result ->> 'error', 200),
        status = case when coalesce((p_result ->> 'retryable')::boolean, true) and e.attempts + 1 < 6 then 'pending' else 'dead' end,
        next_attempt_at = now() + make_interval(mins => least(power(3, e.attempts)::int, 240))
    where id = e.id;
  end if;
end $$;
comment on function api.report_calendar_event(uuid, jsonb) is
  'Service role only: records a write-back attempt under the lease claim_calendar_work gave it ({lease, ...}; '
  'a stale lease, including one voided by a booking change while the worker ran, changes nothing and the row '
  'stays pending). {status: ok, external_id} keeps the calendar''s event id (null after a delete). Failures '
  '{status: failed, retryable, error} back off 1, 3, 9 ... 240 minutes; the sixth, or a non-retryable one, is dead.';

create function api.save_calendar_watch(p_connection_id uuid, p_calendar_id text, p_channel_id text, p_resource_id text,
                                        p_token text, p_expires_at timestamptz) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare c app.calendar_connections;
begin
  select * into c from app.calendar_connections where id = p_connection_id;
  if not found then raise exception 'not_found'; end if;
  if p_token is null or length(p_token) < 32 or p_channel_id is null or p_calendar_id is null or p_expires_at is null then
    raise exception 'invalid_input';
  end if;
  insert into app.calendar_watches (org_id, connection_id, calendar_id, channel_id, resource_id, token_hash, expires_at)
  values (c.org_id, c.id, p_calendar_id, p_channel_id, p_resource_id, extensions.digest(p_token, 'sha256'), p_expires_at)
  on conflict (connection_id, calendar_id) do update
    set channel_id = excluded.channel_id, resource_id = excluded.resource_id,
        token_hash = excluded.token_hash, expires_at = excluded.expires_at;
end $$;
comment on function api.save_calendar_watch(uuid, text, text, text, text, timestamptz) is
  'Service role only: records the push channel for one busy calendar of a connection (replacing the previous '
  'one); only the sha256 of its token (at least 32 characters) is kept. Raises not_found, invalid_input.';

create function api.calendar_push(p_channel_id text, p_token text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare w app.calendar_watches;
begin
  select * into w from app.calendar_watches where channel_id = p_channel_id;
  if not found or w.token_hash <> extensions.digest(coalesce(p_token, ''), 'sha256') then return false; end if;
  update app.calendar_connections set sync_due_at = now() where id = w.connection_id and status = 'active';
  perform private.kick_calendar_sync();
  return true;
end $$;
comment on function api.calendar_push(text, text) is
  'Service role only (calendar-push): a provider says a watched calendar changed. When the channel''s token '
  'matches, the connection syncs now (AC1: busy time within about a minute). False for an unknown channel or a '
  'wrong token; never says which.';

revoke all on function api.begin_calendar_connect(uuid, app.calendar_provider), api.update_calendar_connection(uuid, text[], boolean),
  api.disconnect_calendar(uuid), api.finish_calendar_connect(text, uuid, text), api.calendar_credentials(uuid, uuid),
  api.claim_calendar_work(int, int), api.report_calendar_sync(uuid, jsonb), api.report_calendar_event(uuid, jsonb),
  api.save_calendar_watch(uuid, text, text, text, text, timestamptz), api.calendar_push(text, text)
  from public, anon, authenticated, service_role;
grant execute on function api.begin_calendar_connect(uuid, app.calendar_provider), api.update_calendar_connection(uuid, text[], boolean),
  api.disconnect_calendar(uuid) to authenticated;
grant execute on function api.finish_calendar_connect(text, uuid, text), api.calendar_credentials(uuid, uuid),
  api.claim_calendar_work(int, int), api.report_calendar_sync(uuid, jsonb), api.report_calendar_event(uuid, jsonb),
  api.save_calendar_watch(uuid, text, text, text, text, timestamptz), api.calendar_push(text, text) to service_role;

-- Reconciliation: every minute, kick the worker when anything is due (busy sync every 15 minutes per
-- connection, channels expiring within a day, pending write-backs).
create function ops.kick_calendar_sync_if_due() returns void
language sql volatile security definer set search_path = '' as $$
  select private.kick_calendar_sync() where exists (
    select 1 from app.calendar_connections c where c.status = 'active' and c.sync_due_at <= now()
    union all
    select 1 from app.calendar_watches w join app.calendar_connections c on c.id = w.connection_id
    where c.status = 'active' and w.expires_at < now() + interval '1 day'
    union all
    select 1 from app.calendar_events e where e.status = 'pending' and e.next_attempt_at <= now())
$$;
revoke all on function ops.kick_calendar_sync_if_due() from public, anon, authenticated;
comment on function ops.kick_calendar_sync_if_due() is 'pg_cron every minute: kicks calendar-sync when work is due. Never raises.';
select cron.schedule('kick-calendar-sync', '* * * * *', 'select ops.kick_calendar_sync_if_due()');

-- The org purge (ops.purge_deleted_orgs) deletes rows with user triggers off, so drop_calendar_connection does
-- not run for it: refresh tokens of connections that are gone are swept here instead.
create function ops.sweep_calendar_secrets() returns int
language sql volatile security definer set search_path = '' as $$
  with d as (
    delete from vault.secrets s
    where s.name like 'calendar:%'
      and not exists (select 1 from app.calendar_connections c where c.refresh_secret_id = s.id)
    returning 1)
  select count(*)::int from d
$$;
revoke all on function ops.sweep_calendar_secrets() from public, anon, authenticated;
comment on function ops.sweep_calendar_secrets() is
  'pg_cron hourly: deletes calendar refresh tokens in Vault that no connection points to (left by the org purge, '
  'which runs with triggers off). Returns the number deleted.';
select cron.schedule('sweep-calendar-secrets', '17 * * * *', 'select ops.sweep_calendar_secrets()');

notify pgrst, 'reload schema';
