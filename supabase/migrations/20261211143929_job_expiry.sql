-- #274 (docs/architecture/adr/0012-job-visits.md): a job nobody collects does not stay open forever.
--
-- The day rollover leaves jobs alone on purpose (a repair can take a week). Instead a job that has
-- not changed state for the line's job_hold_days expires, whatever its state: an unclaimed ready
-- job, but also one forgotten in progress. Hourly sweep, idempotent, system actor, reason hold_over.

alter table app.queues
  add column job_hold_days int not null default 14 check (job_hold_days between 1 and 365);
comment on column app.queues.job_hold_days is
  'Jobs line only: days a job may stay in one state before it expires (hold_over). Ignored by other lines.';

create function private.expire_stale_jobs(p_at timestamptz) returns int
language plpgsql volatile set search_path = '' as $$
declare
  ids uuid[];
  queue_ids uuid[];
begin
  select coalesce(array_agg(x.id), '{}'), coalesce(array_agg(distinct x.queue_id), '{}') into ids, queue_ids
  from (
    select v.id, v.queue_id
    from app.visits v
    join app.queues q on q.id = v.queue_id and q.kind = 'jobs'
    where v.status in ('dropped_off', 'in_progress', 'ready')
      and coalesce((select max(e.occurred_at) from app.visit_events e where e.visit_id = v.id), v.joined_at)
          < p_at - make_interval(days => q.job_hold_days)
    order by v.joined_at
    limit 1000
    for update of v skip locked
  ) x;
  if cardinality(ids) = 0 then
    return 0;
  end if;
  perform private.set_actor('system', null, 'expire', 'hold_over');
  update app.visits set status = 'expired', finished_at = p_at where id = any (ids);
  perform private.bump_queue_version(q) from unnest(queue_ids) q;
  return cardinality(ids);
end $$;
comment on function private.expire_stale_jobs(timestamptz) is
  'Expires (reason hold_over) every job in a jobs line whose last event is older than the line''s '
  'job_hold_days at p_at, up to 1000 per call, and returns how many. Idempotent.';
revoke all on function private.expire_stale_jobs(timestamptz) from public, anon, authenticated;

create function ops.expire_jobs_tick() returns int
language sql volatile set search_path = '' as $$
  select private.expire_stale_jobs(now())
$$;
comment on function ops.expire_jobs_tick() is 'Expires jobs held past their line''s job_hold_days. Run hourly by pg_cron (job expire-stale-jobs).';
revoke all on function ops.expire_jobs_tick() from public, anon, authenticated;
select cron.schedule('expire-stale-jobs', '17 * * * *', 'select ops.expire_jobs_tick()');
