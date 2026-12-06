# Staff push alerts (QueueThat Cloud)

Staff get a generic alert when a guest joins, an appointment guest arrives, or a guest writes to
them. No names, no message text: the alert says how many are waiting. Alerts go to browsers that
registered for them (Web Push, VAPID).

## How it flows

1. A guest's join, check-in or message writes a row in `app.visit_events` or `app.visit_messages`.
2. A trigger calls `private.enqueue_staff_alert`, which queues one outbox row per eligible device
   (`push`, to a browser). At most one per device, location and kind every
   30 seconds.
3. `dispatch-notifications` sends it. A device the push service says is gone is deactivated.

Eligibility is in the function comment on `private.enqueue_staff_alert`.

## Secrets

Browsers use the existing `VAPID_*` secrets of `dispatch-notifications`.
