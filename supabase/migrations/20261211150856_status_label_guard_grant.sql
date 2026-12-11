-- Fix for 20261211144139_status_label_text_guard.sql: the label CHECK runs as the writing role on
-- every update of app.locations, and service_role could not execute the SMS text helpers it now
-- calls, so any location update by service_role failed with "permission denied for function".
-- authenticated already could. The helpers only read the blocklist, which service_role may select.
grant execute on function private.sms_fold(text), private.sms_text_problem(text) to service_role;
