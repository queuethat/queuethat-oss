# Google and Outlook calendar sync

Each staff member can connect their own Google Calendar or Microsoft 365 / Outlook calendar
(Account > Calendar). Busy time in the calendars they pick hides their bookable slots, and their
bookings are written into their main calendar. Design: [ADR 0014](../../../docs/architecture/adr/0014-calendar-sync.md).

## What moves where

| Direction | What | Never |
| --- | --- | --- |
| Calendar to QueueThat | start and end of busy time (Google free/busy, Graph `calendarView` with `$select=start,end,showAs,isCancelled`) | titles, attendees, places, descriptions |
| QueueThat to calendar | "first name · service", start and end of the member's own bookings | phone, email, notes, form answers |

Busy time is read from a day back to 60 days ahead. Free, cancelled and "working elsewhere" time does not block.
Editing or deleting a QueueThat event in the calendar changes no booking.

## Set up (once per deployment)

One OAuth app per provider serves every business on the deployment.

1. **Google**: in Google Cloud create an OAuth client of type *Web application*. Enable the Calendar API. Scopes:
   `calendar.calendarlist.readonly`, `calendar.events.freebusy`, `calendar.events.owned`. Publish the app
   (an app left in *Testing* issues refresh tokens that expire after 7 days). Google reviews apps that use
   calendar scopes before they leave the unverified-app warning.
2. **Microsoft**: in Entra ID register an app for *accounts in any organizational directory and personal Microsoft
   accounts*, add a client secret and the delegated permissions `offline_access` and `Calendars.ReadWrite`.
3. Register the redirect URI `https://<your app>/admin/account/calendar` with both.
4. Set Edge Function secrets: `GOOGLE_CALENDAR_CLIENT_ID`, `GOOGLE_CALENDAR_CLIENT_SECRET`,
   `MICROSOFT_CALENDAR_CLIENT_ID`, `MICROSOFT_CALENDAR_CLIENT_SECRET`, `CALENDAR_REDIRECT_URL` (the URI above) and
   `CALENDAR_PUSH_URL` (the public URL of `calendar-push`, for example
   `https://<project>.supabase.co/functions/v1/calendar-push`). A provider without both secrets is not offered.
5. Deploy `calendar-oauth`, `calendar-sync` (with `DISPATCH_SECRET`) and `calendar-push`, and set the Vault secret
   `calendar_sync_url` to the URL of `calendar-sync`, so booking changes and pushes start it at once.

Without `CALENDAR_PUSH_URL` there are no push channels and busy time refreshes every 15 minutes.

## Operating it

- pg_cron starts `calendar-sync` every minute while work is due: busy time every 15 minutes per connection, push
  channels expiring within a day (Google channels last 7 days, Graph subscriptions are renewed after 3), and pending
  writes. A push makes that one connection sync within about a minute.
- A write that fails retries after 1, 3, 9 ... 240 minutes and is dropped after the sixth try.
- A refresh token that stops working (`invalid_grant`) marks the connection *needs reconnecting*: its busy time is
  cleared so booking falls back to QueueThat's own availability, writes pause, and the member sees a reconnect prompt.
- Disconnecting stops push channels, revokes the Google grant (Microsoft has no per-token revoke; a Google grant
  the member also uses for another organisation is left alone), and deletes the token, busy time and write-back
  state. Events already written stay in the calendar.
- An organisation that loses the entitlement, or is suspended, stops syncing at the next claim. An hourly job removes
  any calendar token in Vault that no connection references.
- Connecting needs the `feature.integrations` entitlement; a deployment without plans allows it for everyone.
