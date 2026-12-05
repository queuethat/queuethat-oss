-- Lane P, P3 (staff push): a push service that says a staff device is gone ends its alerts.
-- APNs answers 410, BadDeviceToken, Unregistered or DeviceTokenNotForTopic; a browser's push
-- service 404 or 410. The dispatcher reports those as `gone`, which api.report_outbox_result stores
-- as the row's error_code on a dead row. This trigger watches for that on staff alert rows and
-- deactivates the device, so the next join does not queue for it. Registering the device again
-- (api.register_staff_device) turns it back on.
--
-- Alternative rejected: redefine api.report_outbox_result to switch on the channel. It is a long
-- function other lanes redefine too; a trigger on the row it already writes keeps that one alone.

create function private.deactivate_dead_staff_device() returns trigger
language plpgsql set search_path = '' as $$
begin
  update app.staff_push_devices d set disabled_at = now()
  where d.id = new.recipient_ref and d.org_id = new.org_id and d.disabled_at is null;
  return null;
end $$;
comment on function private.deactivate_dead_staff_device() is
  'AFTER UPDATE on app.notifications: a staff alert row that ends dead with a push service''s '
  '"gone" answer deactivates the device it was for. Other failures (a refused key, an outage) do not.';
revoke all on function private.deactivate_dead_staff_device() from public, anon, authenticated;

create trigger deactivate_dead_staff_device after update of status on app.notifications
  for each row when (
    new.status = 'dead' and old.status = 'claimed' and new.visit_id is null
    and new.channel in ('push', 'apns') and new.template_key like 'staff\_%'
    and new.error_code in ('gone', 'http_404', 'http_410', 'BadDeviceToken', 'Unregistered',
                           'DeviceTokenNotForTopic', 'bad_token', 'invalid_subscription')
  ) execute function private.deactivate_dead_staff_device();
