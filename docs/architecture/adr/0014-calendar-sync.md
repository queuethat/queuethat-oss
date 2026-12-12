# ADR 0014: Two-way Google and Outlook calendar sync

Status: accepted
Ticket: #282. Stages: busy time in the slot engine (this record and its migration), connections and
jobs, the ee adapters and Edge Functions, then the staff screen.

## Context

Salons, advisors, vets and clinics keep each provider's day in Google Calendar or Microsoft 365. The
outbound ICS feed (`ics-feed`) shows QueueThat bookings there, but an appointment the provider makes
outside QueueThat does not block their bookable slots, so staff keep two calendars and double-book.

The slot engine (`private.slot_candidates`) already decides, per staff member, whether a slot is free:
availability windows, days off, time blocks on their staff resource and their own appointments.

## Where outside busy time enters the slot engine

**(A) Rows in `app.time_blocks` on the staff member's resource.** No change to the slot engine. But
a block needs a staff resource at each location (many providers have none), managers can edit or
delete it, and the planning grid shows it with a reason; a sync would then fight hand edits.

**(B) A no-op `private.ext_staff_busy` hook whose body a feature replaces.** Keeps the engine free of
any notion of calendars. But `ee/` ships no migrations, so the replacing body would have to live in
the core migrations anyway (or in a hosted overlay, leaving self-hosters with an ee licence without
it). A hook nobody in this repository can fill is an empty seam.

**(C) A generic table `app.staff_busy` that the engine reads (chosen).** "This member is busy from
… to …, according to source X". It names no calendar vendor: any sync (calendar, shifts from a
rota tool, a future ICS import) writes rows keyed by `source_id` and replaces its own set. The
engine treats a busy range like a day off for that member: on a line with availability windows the
member drops out of `free_staff`; on a provider line the slot disappears even without windows.
Booking (`private.book_core`) checks the same candidates, so a slot that just became busy is also
refused at booking time.

## Connections, tokens and write-back

- `app.calendar_connections`: one row per member, org and provider (`google`, `microsoft`). The
  refresh token is a Vault secret; the row holds its id, never the token. Members read their own
  row's non-secret columns. Creating one is gated by the `feature.integrations` entitlement.
- Busy calendars: the member picks calendar ids; only start and end come back (Google free/busy,
  Graph `calendarView` with `$select=start,end,showAs,isAllDay`). No titles are ever requested.
- Write-back: a trigger on `app.appointments` queues a job per connected member when a booking is
  created, moved, reassigned or cancelled. The worker writes "first name · service" and the time,
  nothing else (no phone, email, notes or form answers), with a deterministic event id so a retry
  never duplicates.
- Push: Google `events.watch` channels and Graph subscriptions point at the `calendar-push` Edge
  Function. It verifies the channel token (stored as sha256) and marks the connection due; the sync
  runs within a minute. Every 5 minutes a reconciliation pass syncs connections that have not synced
  for 15 minutes and renews channels that expire within a day.
- Token refresh failure sets `status = 'reauth_required'`, deletes that connection's busy rows (so
  booking falls back to QueueThat availability) and stops writes; the staff screen shows a reconnect
  prompt. Disconnect revokes at the provider where possible, deletes the Vault secret, busy rows,
  links and jobs.

## Open core boundary

Adapters, Edge Functions and the staff screen live in `ee/`. The tables and RPCs live in the core
migrations like every other ee feature's schema (integrations, roles, shifts): without the ee
functions nothing writes them, and `staff_busy` is a generic input any sync can use. OAuth client
ids and secrets come from Edge Function secrets, so a deployment registers one Google and one
Microsoft app for all its businesses.

## Loop and drift

Events QueueThat writes are opaque, so free/busy returns them too. They overlap only the
appointment that already blocks that member, so they hide nothing new; after a cancel the event is
deleted by the same job run. QueueThat stays the source of truth: editing or deleting our event in
Google changes no appointment.
