-- A member sets their own display name (invite onboarding, #178). Only owners could edit a
-- membership row, so an invited teammate would stay "nameless" in team lists and reports.
-- Extends the member interface (api.set_my_pin is its sibling) rather than adding a pass-through:
-- the alternative, writing the name to auth user metadata, leaves every list reading memberships.
create function api.set_my_name(p_org_id uuid, p_name text)
returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := (select auth.uid());
  v_name text := nullif(btrim(p_name), '');
begin
  if uid is null then raise exception 'not_authenticated'; end if;
  -- A stolen operator token must not rename the person behind it.
  if (private.operator_session()).id is not null then raise exception 'permission_denied' using errcode = '42501'; end if;
  if not exists (select 1 from app.memberships m where m.org_id = p_org_id and m.user_id = uid) then
    raise exception 'not_a_member';
  end if;
  if v_name is null or length(v_name) > 80 or v_name ~ '[[:cntrl:]]' then raise exception 'invalid_input'; end if;
  update app.memberships set display_name = v_name where org_id = p_org_id and user_id = uid;
end $$;
comment on function api.set_my_name(uuid, text) is
  'Sets the signed-in member''s own display name for the org (1 to 80 characters). Refused under an '
  'operator token (permission_denied). Raises invalid_input for an empty, too long or control-character '
  'name, and not_a_member. Idempotent.';
revoke all on function api.set_my_name(uuid, text) from public, anon;
grant execute on function api.set_my_name(uuid, text) to authenticated, service_role;
notify pgrst, 'reload schema';
