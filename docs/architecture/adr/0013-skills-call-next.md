# ADR 0013: Skills and "Call next for me"

Status: proposed (option A built; maintainer choice pending, 2026-12-11)
Ticket: #280. Stages: database (this record), then console, admin and reports.

## Context

Pharmacies, labs, public offices, banks and campuses have staff who serve only some services,
across several lines. Call next works per line, so a free person scans several lists and the
database never checks that they can serve the guest they take.

The database already has one direction of this: `app.service_resources`, "who may serve this
service" (none = anyone), checked by `private.visit_eligible`.

## Options for skills

**(A) A second list on the resource side (built).** `app.resource_skills`: the services a counter
or staff resource serves; none = every service. `visit_eligible` requires both lists to allow the
guest. Nothing changes for anyone who sets no skills, existing "who may serve" setups keep their
meaning, and "only Counter 2 does vaccines" stays one tick on the service.

**(B) Turn the existing list around.** Rows in `service_resources` would mean "this resource serves
only these". One list, but "only Counter 2 does vaccines" becomes "untick vaccines on everyone
else", including each new hire, and live setups would need a one-time rewrite.

## Options for the order across lines

**(1) Each line's next guest competes (chosen).** For every line the caller can reach,
`private.call_order` gives that line's own next eligible guest (appointments due, overdue walk-ins,
hand moves and pools all kept). Among those, the guest furthest past their service's target wait
goes first: minutes since they last entered the line (an appointment from its start time), plus
their priority class offset, minus `services.target_wait_minutes` (none = 0). Ties go to who
entered first. With no targets and no priority this is simply the longest wait.

**(2) One global order of every waiting guest by weighted wait.** Simpler to state, but it would
undo each line's own rules: a guest moved to the front by hand, an appointment due now or a
provider's own guest could be passed by a longer walk-in elsewhere.

A ratio (wait / target) was also considered for the weighting; it cannot rank a service with no
target against one with a target. Subtracting the target can, and reads as "minutes over target".

Also rejected: merging the lines in the client (re-implements the order in TypeScript and races
between staff, interface rule 2).

## Decision

- `api.call_next` gains `p_mode text default 'queue'`; `'for_me'` covers every non-archived line of
  the queue's location within the caller's queue scope. Same locking (`skip locked` on the visit),
  idempotency and errors as today. Under contention a caller whose best candidate is locked takes
  the next line's candidate, not that line's second guest.
- Skills apply to both modes, because they live in `visit_eligible`, the one owner of eligibility.
- `private.waiting_since` is the one place that says when a guest last entered the line.
- `api.service_target_stats` reports, per service with a target, guests called and the share called
  within it.
