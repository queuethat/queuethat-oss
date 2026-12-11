# ADR 0012: Drop-off and pickup jobs are a kind of line

Status: accepted (Riz chose option A on 2026-12-11)
Ticket: #274. Implemented in stages: enum values, engine (this record), alerts, screens.

## Context

Pharmacies, repair shops, garages, groomers and pickup counters hand something over, leave, and are
alerted when it is ready, sometimes days later. A visit today waits for staff to call it, so
"ready" is faked with "called", there is no in-progress state, and a multi-day job is closed by the
service-day rollover and counted in wait quotes.

## Options

**(A) The line has a kind, `jobs` (chosen).** `app.queues.kind` already holds general, provider
and pool; `jobs` joins them. Jobs get their own states: `dropped_off`, `in_progress`, `ready`, then
`served` (picked up). The state machine rows for them start from job-only states, so nothing that
looks at `waiting` can see a job.

**(B) The visit has a kind.** One line could mix walk-ins and drop-offs, but every position, ETA,
capacity, call_next, no-show and display query would need a kind filter. One missed filter would
silently corrupt wait quotes, and the review surface is every one of those queries.

Also rejected: a separate jobs table (duplicates events, tokens and undo) and reusing `called` as
ready (no in-progress state, no multi-day jobs, jobs counted as walk-ins).

## Decision

- New `api.visit_state` values `dropped_off`, `in_progress`, `ready`; new `api.visit_action`
  values `work`, `ready`, `reopen`, `pickup`. Picked up is `served`, so reports, webhooks and
  retention treat a finished job like any finished visit. No signature changes.
- Transitions: dropped_off -> work -> in_progress; dropped_off or in_progress -> ready -> ready;
  ready -> reopen -> in_progress; ready -> pickup -> served; cancel and remove from any of the
  three; expire from any of the three (system only). `allowed_actions` stay derived from
  `app.visit_transitions`, so clients render buttons and never re-derive them.
- `private.guard_visit` starts every visit of a jobs line as `dropped_off` and refuses
  `expected`, so booking cannot put an appointment in a jobs line.
- Accepting predicate (I-8): `private.queue_not_accepting_reason` answers `closed` for a jobs line
  unless the caller is staff of its location. Guests, kiosks, bots and SMS see a closed line, and
  `join_core` refuses them with the usual `queue_not_accepting`. The anonymous surface does not grow.
- A line that has had a visit or booking cannot change to or from `jobs` (`queue_kind_locked`). A visit never moves into or out of a jobs line, and an appointment cannot target one.
- The day rollover and the auto no-show sweep act on expected, waiting, called and serving
  visits only, so an open job survives any number of days.
- No undo for job actions: ready is reversible with `reopen`, and destructive steps (cancel,
  remove, pickup) use the confirm dialog (I-9).

## Consequences

A shop that does both walk-ins and drop-offs runs two lines. Alerts, the `visit.ready` webhook, the
expiry of long-ready jobs, the staff Jobs list and the guest progress page follow in later pull requests.
