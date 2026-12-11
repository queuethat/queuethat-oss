-- #279: recognise returning guests at the desk.
--
-- Matching has one owner: this file. A staff add (and an SMS/WhatsApp/phone join) already links the visit to
-- the org's guest through private.ensure_contact in join_core, so those visits arrive linked. An online or
-- kiosk join is never linked here: anyone can type a regular's number, and a link would file the stranger's
-- visit under the regular's history and greet them by it (the squatting rule in join_core). Instead the
-- typed phone or email is matched at read time and shown to staff as a possible match, which they confirm
-- face to face with api.link_visit_guest. Until then staff see only the saved name and visit count, never
-- the regular's notes, tags or last service. A match needs every contact typed on the visit to be that
-- guest's: a linked visit's guest later gains contacts through consent and link codes, so a stranger
-- typing a regular's email next to their own phone must not be offered. Linking sets guest_id only; the
-- link event becomes the visit's latest, so the action before it can no longer be undone.
--
-- Two alternatives were weighed (CLAUDE.md interface rule 7):
-- 1. Link every join at insert time (the ticket's first idea): one write, no confirm step, but it lets an
--    anonymous caller attach visits to any guest whose number they know. Rejected for that reason.
-- 2. Extend api.guest_badges: it is a list read for up to 200 rows and its return type is fixed; tags,
--    notes and a possible match per row would make the list call heavy. Rejected; one sheet read instead.
--
-- Visibility follows the visit: whoever may open the visit (private.has_queue_access, so the queue-scope
-- setting applies) sees the summary. The guest list itself is org data, so the history spans locations,
-- like api.get_guest. Erased (anonymized) and merged-away guests are never matched.

create type api.guest_recall as (
  match text,                -- 'linked' | 'possible'
  guest_id uuid,
  name text,
  past_visits int,           -- served visits other than this one
  last_visit_at timestamptz, -- the latest of those
  last_service text,
  last_provider text,        -- the provider line's name, never a staff account name
  tags text[],
  notes text[]               -- the 3 newest live guest notes, newest first
);
grant usage on type api.guest_recall to authenticated;

-- The live guest who owns every contact typed on an unlinked visit (phone, email or both). Null when the
-- visit is linked, typed nothing, or any typed contact is unknown or someone else's.
create function private.visit_guest_match(p_v app.visits) returns uuid
language sql stable set search_path = '' as $$
  with typed as (
    select 'phone'::app.contact_channel as channel, p_v.guest_phone_e164 as value
    where p_v.guest_phone_e164 is not null
    union all
    select 'email', lower(p_v.guest_email) where p_v.guest_email is not null
  ), owners as (
    select t.channel, g.id
    from typed t
    left join app.guest_contacts c on c.org_id = p_v.org_id and c.channel = t.channel and c.value = t.value
    left join app.guests g on g.id = c.guest_id and g.anonymized_at is null and g.merged_into_id is null
  )
  select case when p_v.guest_id is null and count(*) > 0 and count(o.id) = count(*)
                   and count(distinct o.id) = 1
              then min(o.id::text)::uuid end
  from owners o
$$;
revoke all on function private.visit_guest_match(app.visits) from public, anon, authenticated;

create function private.guest_recall_of(p_v app.visits, p_guest_id uuid, p_match text) returns api.guest_recall
language sql stable set search_path = '' as $$
  -- A possible match shows only the name and count: the rest waits until staff have confirmed.
  select row(
    p_match, g.id, g.first_name, h.n,
    case when p_match = 'linked' then last.joined_at end,
    case when p_match = 'linked' then last.service end,
    case when p_match = 'linked' then last.provider end,
    case when p_match = 'linked' then
      (select coalesce(array_agg(t.name order by lower(t.name)), '{}')
       from app.guest_tag_links l join app.guest_tags t on t.id = l.tag_id where l.guest_id = g.id)
    else '{}' end,
    case when p_match = 'linked' then
      (select coalesce(array_agg(x.body order by x.created_at desc), '{}')
       from (select n.body, n.created_at from app.guest_notes n
             where n.guest_id = g.id and n.deleted_at is null order by n.created_at desc limit 3) x)
    else '{}' end
  )::api.guest_recall
  from app.guests g
  cross join lateral (
    select count(*)::int as n from app.visits h
    where h.guest_id = g.id and h.id <> p_v.id and h.status = 'served'
  ) h
  left join lateral (
    select h.joined_at, s.name as service, case when q.kind = 'provider' then q.name end as provider
    from app.visits h
    join app.queues q on q.id = h.queue_id
    left join app.services s on s.id = h.service_id
    where h.guest_id = g.id and h.id <> p_v.id and h.status = 'served'
    order by h.joined_at desc limit 1
  ) last on true
  where g.id = p_guest_id and g.org_id = p_v.org_id and g.anonymized_at is null and g.merged_into_id is null
$$;
revoke all on function private.guest_recall_of(app.visits, uuid, text) from public, anon, authenticated;

create function api.guest_recall(p_visit_id uuid) returns setof api.guest_recall
language plpgsql stable security definer set search_path = '' as $$
declare
  v app.visits;
  v_guest uuid;
begin
  select * into v from app.visits where id = p_visit_id;
  if v.id is null or not private.has_queue_access(v.org_id, v.queue_id, 'staff') then
    raise exception 'not_found';
  end if;
  if v.guest_id is not null then
    return query select r.* from private.guest_recall_of(v, v.guest_id, 'linked') r where r.guest_id is not null;
    return;
  end if;
  v_guest := private.visit_guest_match(v);
  if v_guest is not null then
    return query select r.* from private.guest_recall_of(v, v_guest, 'possible') r where r.guest_id is not null;
  end if;
end $$;
comment on function api.guest_recall(uuid) is
  'What staff should know about the guest on a visit: their name, served visits before this one, the '
  'last one''s date, service and provider line, tags and the 3 newest notes. match is linked when the '
  'visit belongs to that guest, possible when the visit is unlinked and every contact typed on it '
  'belongs to that one guest: staff confirm in person, then call link_visit_guest. A possible match '
  'carries only name and past_visits. No row when nothing matches or the guest was erased. Staff '
  'with access to the visit''s line; others not_found. '
  'Staff-only: never sent to guests or displays (I-13). #279.';

create function api.link_visit_guest(p_visit_id uuid) returns setof api.guest_recall
language plpgsql volatile security definer set search_path = '' as $$
declare
  v app.visits;
  v_guest uuid;
begin
  -- Authorize on an unlocked read so a caller who guesses ids takes no lock, then again on the locked row
  -- (a transfer may have moved the visit to a line the caller cannot see).
  select * into v from app.visits where id = p_visit_id;
  if v.id is null or not private.has_queue_access(v.org_id, v.queue_id, 'staff') then
    raise exception 'not_found';
  end if;
  select * into v from app.visits where id = p_visit_id for no key update;
  if not private.has_queue_access(v.org_id, v.queue_id, 'staff') then
    raise exception 'not_found';
  end if;
  if v.guest_id is null then
    -- Confirmed in person, so only a visit that has not finished (a job's drop-off and pickup count).
    if v.status in ('served', 'no_show', 'cancelled', 'removed', 'expired') then
      raise exception 'invalid_input';
    end if;
    v_guest := private.visit_guest_match(v);
    -- Hold the guest so an erase or merge cannot finish under the link.
    if v_guest is null or not exists (
      select 1 from app.guests g
      where g.id = v_guest and g.anonymized_at is null and g.merged_into_id is null for share) then
      raise exception 'invalid_input';
    end if;
    perform private.set_actor('staff', (select auth.uid()), null, 'guest_linked',
                              jsonb_build_object('guest_id', v_guest));
    update app.visits set guest_id = v_guest where id = v.id returning * into v;
  end if;
  return query select r.* from private.guest_recall_of(v, v.guest_id, 'linked') r where r.guest_id is not null;
end $$;
comment on function api.link_visit_guest(uuid) is
  'Staff confirm that the guest on an unlinked visit is the guest-list guest api.guest_recall offered '
  'as possible: the visit joins that guest''s history. The guest is re-derived from the visit''s typed '
  'contact, never taken from the caller. Only a visit that has not finished. A visit '
  'already linked is a no-op. Returns the linked summary. Raises not_found without access to the '
  'visit''s line, invalid_input when nothing matches or the visit has finished. #279.';

revoke all on function api.guest_recall(uuid), api.link_visit_guest(uuid) from public, anon;
grant execute on function api.guest_recall(uuid), api.link_visit_guest(uuid) to authenticated;
