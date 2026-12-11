-- #274: reports. Jobs never wait (no call, no serving time), so every wait and service average already
-- ignores them; the cancellation split by wait time did not (it fell back to the time to close), so
-- api.outcome_rates now leaves jobs lines out. api.job_stats reports jobs on their own: how many were
-- dropped off, made ready and picked up, and the average hours from drop-off to ready and from ready to pickup.

-- redefines api.outcome_rates from 20261030062336_outcome_rates.sql
CREATE OR REPLACE FUNCTION api.outcome_rates(p_location_id uuid, p_from date, p_to date, p_bucket text)
 RETURNS SETOF api.outcome_bucket
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_tz text := private.analytics_tz(p_location_id, p_from, p_to, p_bucket);
begin
  return query
  with v as (
    select
      case p_bucket
        when 'day' then v.service_day::timestamp
        else date_trunc('hour', v.joined_at at time zone private.zone(v_tz))
      end as local_bucket,
      v.status,
      v.called_at is not null as was_called,
      extract(epoch from coalesce(v.called_at, v.finished_at) - v.joined_at) / 60 as waited_min
    from app.visits v
    where v.location_id = p_location_id
      and v.service_day between p_from and p_to
      -- A drop-off and pickup line has no wait, so it is in no rate here (see api.job_stats).
      and not exists (select 1 from app.queues q where q.id = v.queue_id and q.kind = 'jobs')
  )
  select
    v.local_bucket at time zone private.zone(v_tz),
    (count(*) filter (where v.status not in ('expected', 'waiting', 'expired')))::int,
    (count(*) filter (where v.status = 'cancelled'))::int,
    round((count(*) filter (where v.status = 'cancelled'))::numeric
      / nullif(count(*) filter (where v.status not in ('expected', 'waiting', 'expired')), 0), 4)::numeric(5, 4),
    (count(*) filter (where v.was_called))::int,
    (count(*) filter (where v.status = 'no_show'))::int,
    round((count(*) filter (where v.status = 'no_show'))::numeric
      / nullif(count(*) filter (where v.was_called), 0), 4)::numeric(5, 4),
    (count(*) filter (where v.status = 'cancelled' and v.waited_min < 10))::int,
    (count(*) filter (where v.status = 'cancelled' and v.waited_min >= 10 and v.waited_min <= 30))::int,
    (count(*) filter (where v.status = 'cancelled' and v.waited_min > 30))::int
  from v
  group by v.local_bucket
  order by v.local_bucket;
end $function$;

comment on function api.outcome_rates(uuid, date, date, text) is
  'Abandonment and no-show rates per service day or local hour of joining, with numerators and denominators. left_waiting counts visits that are no longer waiting except expired ones (served, no_show, cancelled, removed, called, serving); abandonment_rate = cancelled / left_waiting; no_show_rate = no_show / called. Rates are null when the denominator is 0. Cancelled visits are split by time waited before leaving: under 10, 10 to 30, over 30 minutes. Expired (rollover) visits are in no figure. Drop-off and pickup lines (jobs) are left out: see api.job_stats. Access, range and errors as api.history_stats.';

create type api.job_summary as (
  dropped_off int,
  made_ready int,
  picked_up int,
  avg_hours_to_ready numeric,
  avg_hours_ready_to_pickup numeric
);

create function api.job_stats(p_location_id uuid, p_from date, p_to date)
returns api.job_summary
language plpgsql stable security definer set search_path = '' as $$
declare
  r api.job_summary;
begin
  perform private.analytics_tz(p_location_id, p_from, p_to, 'day');
  with j as (
    select v.id, v.joined_at, v.status,
           (select min(e.occurred_at) from app.visit_events e
             where e.visit_id = v.id and e.to_status = 'ready' and e.undone_by_event_id is null) as ready_at,
           (select max(e.occurred_at) from app.visit_events e
             where e.visit_id = v.id and e.to_status = 'served' and e.undone_by_event_id is null) as picked_up_at
    from app.visits v
    join app.queues q on q.id = v.queue_id and q.kind = 'jobs'
    where v.location_id = p_location_id and v.service_day between p_from and p_to
  )
  select count(*)::int,
         (count(*) filter (where j.ready_at is not null))::int,
         (count(*) filter (where j.status = 'served'))::int,
         round(avg(extract(epoch from j.ready_at - j.joined_at) / 3600)::numeric, 1),
         round(avg(extract(epoch from j.picked_up_at - j.ready_at) / 3600)
               filter (where j.status = 'served' and j.ready_at is not null)::numeric, 1)
  into r from j;
  return r;
end $$;

comment on function api.job_stats(uuid, date, date) is
  'Drop-off and pickup jobs (jobs lines) of the location whose service day is in the range: how many were dropped off, made ready and picked up, and the average hours from drop-off to ready and from ready to pickup (null when there are none). Jobs are in no wait or service figure elsewhere. Managers and up; errors as api.history_stats.';

revoke all on function api.job_stats(uuid, date, date) from public, anon;
grant execute on function api.job_stats(uuid, date, date) to authenticated;

notify pgrst, 'reload schema';
