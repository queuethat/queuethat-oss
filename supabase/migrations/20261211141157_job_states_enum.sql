-- #274 (docs/architecture/adr/0012-job-visits.md): the vocabulary for drop-off and pickup jobs. New enum
-- values cannot be used in the transaction that adds them, so this is its own pull request and the
-- state machine rows, guard and job line kind follow in the next one.
--
-- A job line (app.queues.kind = 'jobs') walks dropped_off -> in_progress -> ready -> served
-- (picked up). The three job states are separate from 'waiting', so no count, position, ETA or
-- call_next that looks at waiting visits can ever see a job.

alter type api.visit_state add value if not exists 'dropped_off';
alter type api.visit_state add value if not exists 'in_progress';
alter type api.visit_state add value if not exists 'ready';

alter type api.visit_action add value if not exists 'work';
alter type api.visit_action add value if not exists 'ready';
alter type api.visit_action add value if not exists 'reopen';
alter type api.visit_action add value if not exists 'pickup';
