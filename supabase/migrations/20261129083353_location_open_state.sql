-- #176: one place that says, for the console, whether each line takes guests and why, and when the
-- location next opens or closes. The console used to show the staff-set state only, so it said
-- "Open: guests can join" while the hours had the location closed (audit G-1, S-1, S-2).
--
-- Why a new function and not a wider api.queue_row / api.public_wait: both composite types are fixed
-- signatures (phase 0), and the console needs the location's hours as well as each line's reason.
-- Alternative considered: have the web compare manual_state with the opening hours itself. Rejected:
-- it would re-derive the accepting predicate (I-8) and compute local dates outside SQL (I-6).

create function api.get_location_open_state(p_location_id uuid)
returns table (
  queue_id uuid,
  manual_state text,
  accepting boolean,
  not_accepting_reason text,
  open_now boolean,
  next_change_at timestamptz,
  suggestion text
)
language plpgsql stable security definer set search_path = '' as $$
declare
  l app.locations;
  v_open boolean;
  v_next timestamptz;
  v_soon boolean;
  v_closed_lines boolean;
  v_unclosed_lines boolean;
  v_suggestion text;
begin
  select * into l from app.locations where id = p_location_id;
  if not found or not private.has_role(l.org_id, l.id, 'staff') then
    raise exception 'not_found';
  end if;

  v_open := private.location_open_at(l.id, now());
  v_next := private.location_next_change(l.id, now());
  -- The next change is a closing while open and an opening while closed.
  v_soon := v_next is not null and v_next <= now() + interval '15 minutes';
  select coalesce(bool_or(q.manual_state = 'closed'), false),
         coalesce(bool_or(q.manual_state <> 'closed'), false)
    into v_closed_lines, v_unclosed_lines
  from app.queues q where q.location_id = l.id and q.archived_at is null;

  v_suggestion := case
    -- Lines staff left closed, when the location is about to open or opened within the last half hour.
    -- Later in the day a closed line is a choice (it was closed on purpose), so nothing is asked.
    when v_closed_lines and not v_open and v_soon then 'open_all'
    when v_closed_lines and v_open
         and not private.location_open_at(l.id, now() - interval '30 minutes') then 'open_all'
    -- Closing time is near, or has passed within the last three hours, with lines still taking guests.
    when v_unclosed_lines and v_open and v_soon then 'close_all'
    when v_unclosed_lines and not v_open
         and private.location_open_at(l.id, now() - interval '3 hours') then 'close_all'
  end;

  return query
  select q.id, q.manual_state::text, r.reason is null, r.reason, v_open, v_next, v_suggestion
  from app.queues q
  cross join lateral (select private.queue_not_accepting_reason(q.id) as reason) r
  where q.location_id = l.id and q.archived_at is null
  order by q.sort_order, q.name;
end $$;
comment on function api.get_location_open_state(uuid) is
  'One row per non-archived queue of the location, for staff of that location: manual_state '
  '(open, paused, closed as staff set it), accepting and not_accepting_reason straight from '
  'private.queue_not_accepting_reason (org_suspended, closed, paused, outside_hours, full), '
  'open_now (the location is inside its opening hours), next_change_at (the next opening or '
  'closing instant, null if it never changes) and suggestion: open_all when lines staff closed '
  'should open (the location opens within 15 minutes or opened within the last 30), close_all when '
  'lines still take guests at or within 15 minutes of closing time (up to three hours after), else null. Suggestions '
  'are prompts; nothing changes by itself. Raises not_found for an unknown location or a caller '
  'who is not staff there.';

revoke all on function api.get_location_open_state(uuid) from public, anon;
grant execute on function api.get_location_open_state(uuid) to authenticated, service_role;
