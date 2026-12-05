# Staff push alerts (QueueThat Cloud)

Staff get a generic alert when a guest joins, an appointment guest arrives, or a guest writes to
them. No names, no message text: the alert says how many are waiting. Self-hosted installs have no
staff app, so they set none of the variables below and nothing is sent.

## How it flows

1. A guest's join, check-in or message writes a row in `app.visit_events` or `app.visit_messages`.
2. A trigger calls `private.enqueue_staff_alert`, which queues one outbox row per eligible device
   (`push` for a browser, `apns` for an iPhone). At most one per device, location and kind every
   30 seconds.
3. `dispatch-notifications` sends it. A device the push service says is gone is deactivated.

Eligibility is in the function comment on `private.enqueue_staff_alert`.

## Secrets (Edge Function `dispatch-notifications`)

| Name | Value |
| --- | --- |
| `APNS_KEY` | contents of the APNs auth key `AuthKey_<id>.p8` |
| `APNS_KEY_ID` | the key's 10-character id |
| `APNS_TEAM_ID` | the Apple developer team id |
| `APNS_BUNDLE_ID` | `com.queuethat.staff` |
| `APNS_ENV` | `sandbox` for development builds; leave unset for production |

Without the first three and the bundle id the `apns` channel is not registered, and its rows
dead-letter as `no_channel`. Browsers use the existing `VAPID_*` secrets.

## Testing without a device

In the iOS simulator, send the same payload the function sends:

```
echo '{"aps":{"alert":{"title":"Main Street","body":"New guest in line. 3 waiting."},"badge":3,"sound":"default","thread-id":"staff"},"url":"/staff"}' > alert.json
xcrun simctl push booted com.queuethat.staff alert.json
```

The sender (HTTP/2, ES256 token) is proven against Apple's sandbox once a real token and key exist.
