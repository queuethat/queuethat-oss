-- #324 (ADR 0015) stage 1: OpenID Connect single sign-on, data model and RPCs.
--
-- An org's owner connects one OIDC provider and proves ownership of email domains with a DNS TXT
-- record. The ee Edge Function sso-oidc (stage 2, service role) does the protocol; every decision
-- about who may sign in is made here, in api.sso_complete, so the function cannot forget a rule:
-- the address must be on one of the org's verified domains, the identity is the provider's
-- (issuer, subject) and not the email, a new member gets the org's default role (never owner or
-- admin), and a deployment can refuse chosen accounts (private.ext_sso_user_allowed).
--
-- Alternatives (interface rule 7): (a) generic external-identity tables shared with a future SAML
-- stage (more abstraction than one provider per org needs today); (b) OIDC-specific tables, one
-- connection per org (chosen). For the sign-in decision: (a) the function reads rows and decides in
-- TypeScript (a second place for the rules); (b) one definer function decides (chosen).

insert into app.entitlement_defaults (key, value, description) values
  ('feature.sso', 'true', 'Whether the org may connect a single sign-on provider');

create table app.sso_connections (
  org_id uuid primary key references app.organizations (id) on delete cascade,
  -- https, except a local mock provider for tests; the Edge Function refuses non-https issuers outside local development
  issuer text not null check (length(issuer) <= 512
    and issuer ~ '^(https://[A-Za-z0-9.-]+(:[0-9]+)?|http://(localhost|127\.0\.0\.1)(:[0-9]+)?)(/[A-Za-z0-9._~%!$&''()*+,;=:@/-]*)?$'
    and issuer !~ '/$'),
  client_id text not null check (length(client_id) between 1 and 256),
  client_secret_id uuid,
  status text not null default 'active' check (status in ('active', 'disabled')),
  jit_enabled boolean not null default true,
  default_role app.member_role not null default 'staff' check (default_role in ('staff', 'manager')),
  enforced boolean not null default false,
  -- Some providers (Microsoft Entra) never send email_verified. Off: such a token is refused. An owner turns it on
  -- only for a provider where the org alone controls every address.
  allow_unverified_email boolean not null default false,
  -- set the first time an owner signs in through this connection; enforcement needs it (stage 4)
  tested_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (not enforced or tested_at is not null)
);
comment on table app.sso_connections is
  'An org''s single OIDC provider (#324). The client secret is in Vault (client_secret_id); nothing here is readable '
  'by clients: owners and admins read api.sso_settings, which leaves the secret out.';
alter table app.sso_connections enable row level security;
create policy sso_connections_select on app.sso_connections for select to authenticated using (false);
revoke all on app.sso_connections from public, anon, authenticated;
grant all on app.sso_connections to service_role;
create trigger forbid_org_change before update on app.sso_connections
  for each row execute function private.forbid_org_change();
create trigger plan_feature before insert on app.sso_connections
  for each row execute function private.enforce_feature('feature.sso');

create table app.sso_domains (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references app.organizations (id) on delete cascade,
  domain text not null check (length(domain) <= 253
    and domain ~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$'),
  verify_token text not null default encode(extensions.gen_random_bytes(18), 'hex'),
  verified_at timestamptz,
  created_at timestamptz not null default now(),
  unique (org_id, domain)
);
-- a domain is verified by one org at a time; unverified claims may coexist
create unique index sso_domains_verified_idx on app.sso_domains (domain) where verified_at is not null;
comment on table app.sso_domains is
  'Email domains an org has claimed for single sign-on (#324). Proven by a DNS TXT record _queuethat-sso.<domain> '
  'holding verify_token; only verified rows count anywhere. Written by the sso RPCs.';
alter table app.sso_domains enable row level security;
create policy sso_domains_select on app.sso_domains for select to authenticated using (false);
revoke all on app.sso_domains from public, anon, authenticated;
grant all on app.sso_domains to service_role;
create trigger forbid_org_change before update on app.sso_domains
  for each row execute function private.forbid_org_change();

create table app.sso_identities (
  org_id uuid not null,
  issuer text not null,
  subject text not null check (length(subject) between 1 and 255),
  user_id uuid not null,
  created_at timestamptz not null default now(),
  last_login_at timestamptz not null default now(),
  primary key (org_id, issuer, subject),
  unique (org_id, user_id),
  -- removing a member removes their provider identity with them
  foreign key (org_id, user_id) references app.memberships (org_id, user_id) on delete cascade
);
comment on table app.sso_identities is
  'Binds a provider identity (issuer, subject) to a member (#324). After the first sign-in the provider''s subject, not '
  'the email, decides who signs in. Written only by api.sso_complete.';
alter table app.sso_identities enable row level security;
create policy sso_identities_select on app.sso_identities for select to authenticated using (false);
revoke all on app.sso_identities from public, anon, authenticated;
grant all on app.sso_identities to service_role;

create table app.sso_states (
  state_hash bytea primary key,
  org_id uuid not null references app.organizations (id) on delete cascade,
  nonce text not null,
  -- sha256 of a random cookie value set by /start: only the browser that started the sign-in can finish it
  binding_hash bytea not null,
  expires_at timestamptz not null
);
create index sso_states_expiry_idx on app.sso_states (expires_at);
comment on table app.sso_states is 'One-time sign-in state for the sso-oidc function (#324): sha256 of the state, the nonce, 10 minutes.';
alter table app.sso_states enable row level security;
create policy sso_states_select on app.sso_states for select to authenticated using (false);
revoke all on app.sso_states from public, anon, authenticated;
grant all on app.sso_states to service_role;

-- A deleted connection (owner action, org purge) takes its secret with it.
create function private.drop_sso_connection() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from vault.secrets where id = old.client_secret_id;
  return old;
end $$;
revoke all on function private.drop_sso_connection() from public, anon, authenticated;
create trigger drop_sso_connection before delete on app.sso_connections
  for each row execute function private.drop_sso_connection();

-- Owners only: who may sign in to an org is the most sensitive setting it has.
create function private.require_sso_owner(p_org_id uuid) returns void
language plpgsql stable set search_path = '' as $$
begin
  if (select auth.uid()) is null then raise exception 'not_authenticated'; end if;
  perform private.require_people_manager(p_org_id, 'admin');
end $$;
revoke all on function private.require_sso_owner(uuid) from public, anon, authenticated;

create function private.sso_settings_json(p_org_id uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'connection', (select to_jsonb(c) from (
        select s.issuer, s.client_id, (s.client_secret_id is not null) as has_secret, s.status, s.jit_enabled,
               s.default_role, s.enforced, s.tested_at, s.allow_unverified_email
        from app.sso_connections s where s.org_id = p_org_id) c),
    'domains', coalesce((select jsonb_agg(jsonb_build_object(
        'domain', d.domain, 'verified', d.verified_at is not null,
        'txt_name', '_queuethat-sso.' || d.domain, 'txt_value', 'queuethat-sso=' || d.verify_token) order by d.domain)
      from app.sso_domains d where d.org_id = p_org_id), '[]'::jsonb))
$$;
revoke all on function private.sso_settings_json(uuid) from public, anon, authenticated;

create function api.sso_settings(p_org_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare actor app.member_role := private.caller_role(p_org_id);
begin
  if actor is null then raise exception 'not_found'; end if;
  if actor < 'admin' then raise exception 'permission_denied' using errcode = '42501'; end if;
  return private.sso_settings_json(p_org_id);
end $$;
comment on function api.sso_settings(uuid) is
  'Owners and admins: {connection, domains}. connection is null until one is saved and never includes the client '
  'secret (only has_secret). Each domain carries the TXT record to publish. Raises not_found for a non-member, '
  'permission_denied below admin.';

create function api.save_sso_connection(p_org_id uuid, p_issuer text, p_client_id text, p_client_secret text,
                                        p_jit_enabled boolean, p_default_role text,
                                        p_allow_unverified_email boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c app.sso_connections;
  v_issuer text := btrim(coalesce(p_issuer, ''));
  v_client text := btrim(coalesce(p_client_id, ''));
  v_secret text := nullif(p_client_secret, '');
  v_role app.member_role;
  v_changed boolean;
begin
  perform private.require_sso_owner(p_org_id);
  begin
    v_role := coalesce(p_default_role, 'staff')::app.member_role;
  exception when invalid_text_representation then raise exception 'invalid_input';
  end;
  if v_role not in ('staff', 'manager') or v_client = '' then raise exception 'invalid_input'; end if;
  select * into c from app.sso_connections where org_id = p_org_id for update;
  if not found then
    if v_secret is null then raise exception 'invalid_input'; end if;
    begin
      insert into app.sso_connections (org_id, issuer, client_id, jit_enabled, default_role, allow_unverified_email)
      values (p_org_id, v_issuer, v_client, coalesce(p_jit_enabled, true), v_role, coalesce(p_allow_unverified_email, false)) returning * into c;
    exception when check_violation then raise exception 'invalid_input';
    end;
  else
    -- another provider or client: earlier sign-ins and the test no longer apply, enforcement goes off
    v_changed := c.issuer is distinct from v_issuer or c.client_id is distinct from v_client or v_secret is not null;
    begin
      update app.sso_connections set issuer = v_issuer, client_id = v_client,
        jit_enabled = coalesce(p_jit_enabled, jit_enabled), default_role = v_role, updated_at = now(),
        allow_unverified_email = coalesce(p_allow_unverified_email, allow_unverified_email),
        tested_at = case when v_changed then null else tested_at end,
        enforced = case when v_changed then false else enforced end
      where org_id = p_org_id returning * into c;
    exception when check_violation then raise exception 'invalid_input';
    end;
    delete from app.sso_identities where org_id = p_org_id and issuer <> v_issuer;
  end if;
  if v_secret is not null then
    if c.client_secret_id is null then
      update app.sso_connections set client_secret_id = vault.create_secret(v_secret, 'sso:' || p_org_id)
      where org_id = p_org_id;
    else
      perform vault.update_secret(c.client_secret_id, v_secret);
    end if;
  end if;
  return private.sso_settings_json(p_org_id);
end $$;
comment on function api.save_sso_connection(uuid, text, text, text, boolean, text, boolean) is
  'Owners only: creates or updates the org''s one OIDC connection and returns api.sso_settings. A secret is required '
  'the first time and write-only afterwards (null keeps it). p_default_role is staff or manager. '
  'p_allow_unverified_email accepts tokens without an email_verified claim (off by default). Changing the issuer, '
  'client or secret clears the test and switches enforcement off; a new issuer drops the old provider identities. '
  'Creating is refused with feature_not_in_plan when the org''s plan lacks it; updating never is. Raises '
  'not_authenticated, not_found, permission_denied, forbidden_role (admins), invalid_input, org_suspended.';

create function api.delete_sso_connection(p_org_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_sso_owner(p_org_id);
  delete from app.sso_identities where org_id = p_org_id;
  delete from app.sso_states where org_id = p_org_id;
  delete from app.sso_connections where org_id = p_org_id;
  return private.sso_settings_json(p_org_id);
end $$;
comment on function api.delete_sso_connection(uuid) is
  'Owners only: removes the connection, its secret, identities and pending sign-ins; the claimed domains stay. '
  'Members keep their accounts and can sign in the usual way. Repeating it changes nothing. Raises as save_sso_connection.';

create function api.add_sso_domain(p_org_id uuid, p_domain text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_domain text := lower(btrim(coalesce(p_domain, '')));
begin
  perform private.require_sso_owner(p_org_id);
  if v_domain ~ '^@' then v_domain := substr(v_domain, 2); end if;
  if v_domain !~ '^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$' or length(v_domain) > 253 then
    raise exception 'invalid_input';
  end if;
  if exists (select 1 from app.sso_domains where domain = v_domain and verified_at is not null and org_id <> p_org_id) then
    raise exception 'domain_taken';
  end if;
  if (select count(*) from app.sso_domains where org_id = p_org_id) >= 10
     and not exists (select 1 from app.sso_domains where org_id = p_org_id and domain = v_domain) then
    raise exception 'plan_limit_reached' using detail = '10';
  end if;
  insert into app.sso_domains (org_id, domain) values (p_org_id, v_domain) on conflict (org_id, domain) do nothing;
  return private.sso_settings_json(p_org_id);
end $$;
comment on function api.add_sso_domain(uuid, text) is
  'Owners only: claims an email domain (up to 10 per org) and returns api.sso_settings with the TXT record to publish. '
  'Claiming it again changes nothing. Raises invalid_input, domain_taken (another org has verified it), '
  'plan_limit_reached, and the errors of save_sso_connection.';

create function api.remove_sso_domain(p_org_id uuid, p_domain text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform private.require_sso_owner(p_org_id);
  delete from app.sso_domains where org_id = p_org_id and domain = lower(btrim(coalesce(p_domain, '')));
  -- with no verified domain left nobody can be required to use SSO
  if not exists (select 1 from app.sso_domains where org_id = p_org_id and verified_at is not null) then
    update app.sso_connections set enforced = false where org_id = p_org_id and enforced;
  end if;
  return private.sso_settings_json(p_org_id);
end $$;
comment on function api.remove_sso_domain(uuid, text) is
  'Owners only: drops a claimed domain. Removing the last verified domain switches enforcement off. Repeating it '
  'changes nothing. Raises as add_sso_domain.';

-- Service role: used by the sso-oidc Edge Function and the domain check.
create function api.sso_find(p_domain text, p_org_id uuid) returns table (org_id uuid, issuer text, client_id text, client_secret text)
language sql stable security definer set search_path = '' as $$
  select c.org_id, c.issuer, c.client_id, d.decrypted_secret
  from app.sso_connections c
  join app.organizations o on o.id = c.org_id and o.status = 'active'
  left join vault.decrypted_secrets d on d.id = c.client_secret_id
  where c.status = 'active' and c.client_secret_id is not null
    and ((p_org_id is not null and c.org_id = p_org_id)
      or (p_org_id is null and p_domain is not null and exists (
            select 1 from app.sso_domains s where s.org_id = c.org_id and s.verified_at is not null
              and s.domain = lower(btrim(p_domain)))))
  limit 1
$$;
comment on function api.sso_find(text, uuid) is
  'Service role only: the active connection for an org id, or for a verified email domain when the id is null, with the '
  'decrypted client secret. Empty when there is none, so an unknown domain and an unknown org look the same.';

create function api.sso_begin(p_org_id uuid, p_binding text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_state text := encode(extensions.gen_random_bytes(24), 'hex'); v_nonce text := encode(extensions.gen_random_bytes(18), 'hex');
begin
  if not exists (select 1 from app.sso_connections where org_id = p_org_id and status = 'active') then
    raise exception 'not_found';
  end if;
  delete from app.sso_states where expires_at < now();
  if length(coalesce(p_binding, '')) < 16 then raise exception 'invalid_input'; end if;
  insert into app.sso_states (state_hash, org_id, nonce, binding_hash, expires_at)
  values (extensions.digest(v_state, 'sha256'), p_org_id, v_nonce, extensions.digest(p_binding, 'sha256'), now() + interval '10 minutes');
  return jsonb_build_object('state', v_state, 'nonce', v_nonce);
end $$;
comment on function api.sso_begin(uuid, text) is
  'Service role only: stores a one-time sign-in state (valid 10 minutes, only its hash is kept) bound to the browser '
  'secret p_binding (min 16 characters) and returns {state, nonce}. Raises not_found when the org has no active '
  'connection, invalid_input for a short binding.';

create function api.sso_take_state(p_state text, p_binding text) returns table (org_id uuid, nonce text)
language plpgsql volatile security definer set search_path = '' as $$
begin
  return query
    delete from app.sso_states s where s.state_hash = extensions.digest(coalesce(p_state, ''), 'sha256')
    returning s.org_id, case when s.expires_at > now() and s.binding_hash = extensions.digest(coalesce(p_binding, ''), 'sha256') then s.nonce end;
end $$;
comment on function api.sso_take_state(text, text) is
  'Service role only: consumes a sign-in state and returns its org and nonce; the nonce is null when the state expired or '
  'the browser secret does not match (the state is consumed either way). Empty for an unknown or used state.';

create function api.sso_verify_domain(p_org_id uuid, p_domain text, p_txt_values text[]) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare d app.sso_domains;
begin
  select * into d from app.sso_domains where org_id = p_org_id and domain = lower(btrim(coalesce(p_domain, ''))) for update;
  if not found then return false; end if;
  if d.verified_at is not null then return true; end if;
  -- the record the owner was shown; the function only reports what DNS said
  if not exists (select 1 from unnest(coalesce(p_txt_values, '{}')) v where btrim(v, ' "') = 'queuethat-sso=' || d.verify_token) then
    return false;
  end if;
  begin
    update app.sso_domains set verified_at = now() where id = d.id;
  exception when unique_violation then return false;
  end;
  return true;
end $$;
comment on function api.sso_verify_domain(uuid, text, text[]) is
  'Service role only: marks a claimed domain verified when p_txt_values (what DNS returned for _queuethat-sso.<domain>) '
  'holds the org''s verification record. True when verified (also when it already was); false when the org has not '
  'claimed the domain, the record is missing, or another org verified the domain first.';

-- Enforcement (stage 4, #327). A member of an org that requires SSO, whose email is on one of its verified
-- domains, may only start a session through SSO. Owners of that org are exempt (break-glass: a broken provider
-- never locks the org out). Supabase Auth calls private.sso_access_token_hook when it issues a token (the
-- custom_access_token hook, enabled in config.toml); it refuses every other way of starting a session.
-- api.sso_complete leaves a two-minute marker for the user, which the SSO session's own token issuance consumes.
create table app.sso_sessions (
  user_id uuid primary key, -- no foreign key: a cascade key to auth.users would hold a login back from the org purge
  expires_at timestamptz not null
);
comment on table app.sso_sessions is 'One-time marker (30 seconds) that api.sso_complete just accepted this user, consumed by private.sso_access_token_hook.';
alter table app.sso_sessions enable row level security;
create policy sso_sessions_select on app.sso_sessions for select to authenticated using (false);
revoke all on app.sso_sessions from public, anon, authenticated;
grant all on app.sso_sessions to service_role;

create function private.sso_enforced_for(p_user_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  -- owners of any org are exempt (break-glass); a member is covered by an org's rule when their email is on its
  -- verified domain or they have signed in through its provider (so changing the email does not escape it)
  select not exists (select 1 from app.memberships o where o.user_id = p_user_id and o.role = 'owner')
    and exists (
    select 1
    from app.memberships m
    join app.sso_connections c on c.org_id = m.org_id and c.enforced and c.status = 'active'
    where m.user_id = p_user_id
      and (exists (select 1 from app.sso_identities i where i.org_id = m.org_id and i.user_id = m.user_id)
        or exists (select 1 from auth.users u join app.sso_domains d on d.org_id = m.org_id and d.verified_at is not null
                   and d.domain = split_part(lower(u.email), '@', 2) where u.id = m.user_id))
  )
$$;
comment on function private.sso_enforced_for(uuid) is
  'True when the user is a non-owner member of an org that requires single sign-on and their email is on one of its verified domains.';
revoke all on function private.sso_enforced_for(uuid) from public, anon, authenticated;

create function private.sso_access_token_hook(event jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_user uuid := nullif(event ->> 'user_id', '')::uuid;
  v_method text := coalesce(event ->> 'authentication_method', '');
begin
  -- a refresh continues a session that was already allowed; a user nobody requires SSO of is untouched
  if v_method = 'token_refresh' or v_user is null or not private.sso_enforced_for(v_user) then
    return jsonb_build_object('claims', event -> 'claims');
  end if;
  if v_method in ('magiclink', 'otp') and exists (select 1 from app.sso_sessions where user_id = v_user and expires_at > now()) then
    delete from app.sso_sessions where user_id = v_user;
    return jsonb_build_object('claims', event -> 'claims');
  end if;
  return jsonb_build_object('error', jsonb_build_object('http_code', 403, 'message', 'sso_required'));
end $$;
comment on function private.sso_access_token_hook(jsonb) is
  'Supabase Auth custom_access_token hook. Refuses (403 sso_required) a new session for a user private.sso_enforced_for '
  'names unless api.sso_complete accepted them in the last 30 seconds. Refresh-token grants always pass. Needs '
  '[auth.hook.custom_access_token] pointing here (config.toml; hosted projects set it in the dashboard).';
revoke all on function private.sso_access_token_hook(jsonb) from public, anon, authenticated;
grant usage on schema private to supabase_auth_admin;
grant execute on function private.sso_access_token_hook(jsonb) to supabase_auth_admin;

create function api.set_sso_enforced(p_org_id uuid, p_enforced boolean) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare c app.sso_connections;
begin
  perform private.require_sso_owner(p_org_id);
  select * into c from app.sso_connections where org_id = p_org_id for update;
  if not found then raise exception 'not_found'; end if;
  if coalesce(p_enforced, false) then
    if c.tested_at is null then raise exception 'not_tested'; end if;
    if c.status <> 'active' or not exists (select 1 from app.sso_domains where org_id = p_org_id and verified_at is not null) then
      raise exception 'sso_not_available';
    end if;
  end if;
  update app.sso_connections set enforced = coalesce(p_enforced, false), updated_at = now() where org_id = p_org_id;
  if coalesce(p_enforced, false) and not c.enforced then
    -- sessions opened by password or emailed code before now must not outlive the rule
    delete from auth.sessions s where private.sso_enforced_for(s.user_id)
      and exists (select 1 from app.memberships m where m.user_id = s.user_id and m.org_id = p_org_id);
  end if;
  return private.sso_settings_json(p_org_id);
end $$;
comment on function api.set_sso_enforced(uuid, boolean) is
  'Owners only: requires (true) or stops requiring (false) single sign-on for members on the org''s verified domains. '
  'Owners themselves can always sign in by email code. Switching it on needs a successful test sign-in by an owner and a '
  'verified domain. Repeating it changes nothing. Raises not_found (no connection), not_tested, sso_not_available, '
  'and the errors of save_sso_connection.';
revoke all on function api.set_sso_enforced(uuid, boolean) from public, anon;
grant execute on function api.set_sso_enforced(uuid, boolean) to authenticated, service_role;

-- Extension point: a deployment can keep some accounts out of single sign-on (for example staff of the
-- operator that runs the service). Nothing in this repository is refused.
create function private.ext_sso_user_allowed(p_user_id uuid) returns boolean
language sql stable set search_path = '' as $$ select true $$;
revoke all on function private.ext_sso_user_allowed(uuid) from public, anon, authenticated;
comment on function private.ext_sso_user_allowed(uuid) is
  'Extension hook: false keeps this account out of single sign-on, so api.sso_complete raises operator_forbidden. '
  'Called with an existing or just-created user, never with guest data. Returns true here.';

create function api.sso_complete(p_org_id uuid, p_issuer text, p_subject text, p_email text, p_email_verified boolean,
                                 p_new_user_id uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  c app.sso_connections;
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_domain text := split_part(lower(btrim(coalesce(p_email, ''))), '@', 2);
  v_user uuid;
  v_created boolean := false;
  m app.memberships;
begin
  select * into c from app.sso_connections where org_id = p_org_id and status = 'active';
  if not found or c.issuer is distinct from p_issuer then raise exception 'sso_not_available'; end if;
  if exists (select 1 from app.organizations o where o.id = p_org_id and o.status <> 'active') then
    raise exception 'org_suspended';
  end if;
  if coalesce(btrim(p_subject), '') = '' or btrim(coalesce(p_email, '')) !~ '^[A-Za-z0-9._%+-]{1,128}@[A-Za-z0-9.-]{1,253}$' then raise exception 'invalid_input'; end if;
  if p_email_verified is false or (p_email_verified is null and not c.allow_unverified_email) then
    raise exception 'email_not_verified';
  end if;
  if not exists (select 1 from app.sso_domains d where d.org_id = p_org_id and d.verified_at is not null and d.domain = v_domain) then
    raise exception 'domain_not_verified';
  end if;

  select i.user_id into v_user from app.sso_identities i
  where i.org_id = p_org_id and i.issuer = p_issuer and i.subject = p_subject;
  if v_user is null then
    if p_new_user_id is not null then
      -- the function created this user after a first pass; it must be that address and brand new
      select u.id into v_user from auth.users u
      where u.id = p_new_user_id and lower(u.email) = v_email and u.created_at > now() - interval '5 minutes'
        and not exists (select 1 from app.memberships x where x.user_id = u.id);
      if v_user is null then raise exception 'invalid_input'; end if;
      v_created := true;
    else
      select u.id into v_user from auth.users u where lower(u.email) = v_email and u.deleted_at is null limit 1;
      if v_user is not null and not exists (select 1 from auth.users u where u.id = v_user and u.email_confirmed_at is not null) then
        -- someone registered this address but nobody proved they own it (pre-hijacking): drop that account, its password with it
        if exists (select 1 from app.memberships x where x.user_id = v_user) then raise exception 'user_disabled'; end if;
        delete from auth.users where id = v_user;
        v_user := null;
      end if;
      if v_user is null then
        if not c.jit_enabled then raise exception 'not_a_member'; end if;
        return jsonb_build_object('status', 'create_user');
      end if;
    end if;
  end if;

  if exists (select 1 from auth.users u where u.id = v_user and (u.deleted_at is not null or u.banned_until > now())) then
    raise exception 'user_disabled';
  end if;
  if not private.ext_sso_user_allowed(v_user) then raise exception 'operator_forbidden'; end if;
  -- this member is already tied to another provider identity: an admin must remove them first
  if exists (select 1 from app.sso_identities i where i.org_id = p_org_id and i.user_id = v_user
             and (i.issuer, i.subject) <> (p_issuer, p_subject)) then
    raise exception 'identity_mismatch';
  end if;

  select * into m from app.memberships where org_id = p_org_id and user_id = v_user;
  if not found then
    if not c.jit_enabled then raise exception 'not_a_member'; end if;
    insert into app.memberships (org_id, user_id, role, location_ids) values (p_org_id, v_user, c.default_role, null)
    returning * into m;
    v_created := true;
  end if;

  insert into app.sso_identities (org_id, issuer, subject, user_id) values (p_org_id, p_issuer, p_subject, v_user)
  on conflict (org_id, issuer, subject) do update set last_login_at = now();
  insert into app.sso_sessions (user_id, expires_at) values (v_user, now() + interval '30 seconds')
  on conflict (user_id) do update set expires_at = excluded.expires_at;
  -- an owner who can sign in through the connection has tested it
  if m.role = 'owner' then
    update app.sso_connections set tested_at = coalesce(tested_at, now()) where org_id = p_org_id;
  end if;
  return jsonb_build_object('status', 'ok', 'user_id', v_user, 'role', m.role, 'created_membership', v_created,
                            'email', (select u.email from auth.users u where u.id = v_user));
end $$;
comment on function api.sso_complete(uuid, text, text, text, boolean, uuid) is
  'Service role only: decides a provider sign-in after the function verified the ID token. Returns {status: ok, user_id, '
  'email, role, created_membership}, or {status: create_user} when no account has that address: the function then creates '
  'it and calls again with p_new_user_id. The address must be on a verified domain of the org and email_verified must not be '
  'false; the identity is (issuer, subject) after the first sign-in; a missing membership is created with the connection''s '
  'default role when JIT is on. An owner''s success marks the connection tested. Raises sso_not_available, org_suspended, '
  'invalid_input, email_not_verified, domain_not_verified, user_disabled, operator_forbidden (an extension refused the account), identity_mismatch, not_a_member.';

revoke all on function api.sso_settings(uuid), api.save_sso_connection(uuid, text, text, text, boolean, text, boolean),
  api.delete_sso_connection(uuid), api.add_sso_domain(uuid, text), api.remove_sso_domain(uuid, text),
  api.sso_find(text, uuid), api.sso_begin(uuid, text), api.sso_take_state(text, text), api.sso_verify_domain(uuid, text, text[]),
  api.sso_complete(uuid, text, text, text, boolean, uuid) from public, anon;
grant execute on function api.sso_settings(uuid), api.save_sso_connection(uuid, text, text, text, boolean, text, boolean),
  api.delete_sso_connection(uuid), api.add_sso_domain(uuid, text), api.remove_sso_domain(uuid, text) to authenticated, service_role;
revoke execute on function api.sso_find(text, uuid), api.sso_begin(uuid, text), api.sso_take_state(text, text),
  api.sso_verify_domain(uuid, text, text[]), api.sso_complete(uuid, text, text, text, boolean, uuid) from authenticated;
grant execute on function api.sso_find(text, uuid), api.sso_begin(uuid, text), api.sso_take_state(text, text),
  api.sso_verify_domain(uuid, text, text[]), api.sso_complete(uuid, text, text, text, boolean, uuid) to service_role;

notify pgrst, 'reload schema';
