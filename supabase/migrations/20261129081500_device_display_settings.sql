-- #180: per-screen settings for the waiting-room TV board.
--
-- Each display picks its own layout, theme, whether queue names show, and its call sound. The
-- settings live on app.devices and are read by the screen itself through
-- api.device_display_config, which also carries the business name, logo and the hide-product-name
-- flag, so a paired screen needs no direct table read for its header and footer.

alter table app.devices
  add column board_layout text not null default 'focus'
    constraint devices_board_layout_check check (board_layout in ('focus', 'board', 'spotlight')),
  add column board_theme text not null default 'light'
    constraint devices_board_theme_check check (board_theme in ('light', 'dark')),
  add column show_queue_names boolean not null default true,
  add column sound_mode text not null default 'off'
    constraint devices_sound_mode_check check (sound_mode in ('off', 'chime', 'chime-speech'));

------------------------------------------------------------------------------------------------
-- Admin: change a display's settings
------------------------------------------------------------------------------------------------

create function api.set_device_display(p_device_id uuid, p_settings jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  d app.devices;
begin
  select * into d from app.devices where id = p_device_id and revoked_at is null;
  if not found or not private.has_role(d.org_id, d.location_id, 'admin') then
    raise exception 'not_found';
  end if;
  if d.kind <> 'display' or p_settings is null or jsonb_typeof(p_settings) <> 'object'
     or exists (select 1 from jsonb_object_keys(p_settings) k
                where k not in ('layout', 'theme', 'show_queue_names', 'sound'))
     or (p_settings ? 'show_queue_names' and jsonb_typeof(p_settings -> 'show_queue_names') <> 'boolean') then
    raise exception 'invalid_input';
  end if;
  begin
    update app.devices set
      board_layout = coalesce(p_settings ->> 'layout', board_layout),
      board_theme = coalesce(p_settings ->> 'theme', board_theme),
      show_queue_names = coalesce((p_settings ->> 'show_queue_names')::boolean, show_queue_names),
      sound_mode = coalesce(p_settings ->> 'sound', sound_mode)
    where id = d.id;
  exception when check_violation then
    raise exception 'invalid_input';
  end;
end $$;
comment on function api.set_device_display(uuid, jsonb) is
  'Changes a paired display''s board settings. p_settings is an object with any of: layout '
  '(focus, board, spotlight), theme (light, dark), show_queue_names (boolean), sound (off, chime, '
  'chime-speech); keys left out keep their value, and setting the same value again changes nothing. '
  'Admins of the device''s location only; raises not_found for a device the caller cannot see or '
  'a revoked one, and invalid_input for a kiosk, an unknown key or a value outside the lists.';
revoke all on function api.set_device_display(uuid, jsonb) from public, anon;
grant execute on function api.set_device_display(uuid, jsonb) to authenticated, service_role;

------------------------------------------------------------------------------------------------
-- Device: my board settings and my business's header
------------------------------------------------------------------------------------------------

create function api.device_display_config() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  d app.devices;
  o app.organizations;
begin
  select * into d from app.devices
  where auth_user_id = (select auth.uid()) and revoked_at is null and kind = 'display';
  if not found then
    raise exception 'not_found';
  end if;
  select * into o from app.organizations where id = d.org_id;
  return jsonb_build_object(
    'layout', d.board_layout,
    'theme', d.board_theme,
    'show_queue_names', d.show_queue_names,
    'sound', d.sound_mode,
    'org_name', o.name,
    'logo_url', case when o.logo_path is not null
      then '/storage/v1/object/public/branding/' || o.logo_path end,
    'hide_product_branding', o.hide_product_branding);
end $$;
comment on function api.device_display_config() is
  'For the calling paired display: its board settings (layout, theme, show_queue_names, sound) and '
  'its organization''s name, logo (a path under the API origin, or null) and hide_product_branding '
  'flag. Nothing about guests. Raises not_found for anyone who is not a paired, unrevoked display.';
revoke all on function api.device_display_config() from public, anon;
grant execute on function api.device_display_config() to authenticated, service_role;

notify pgrst, 'reload schema';
