# Capabilities

A capability says what one location can do right now, resolved by the database from the plan's
entitlements plus setup state. Screens read the answer; none decides it. Today: `texting` (the
business switched text messages on and its plan allows paid channels).

Where it lives:

- `private.location_capabilities(location_id)` returns `{"<capability>": boolean}`. This is the only
  place that decides.
- `api.get_location_public(slug).capabilities` carries it on the payload guest, kiosk, booking and
  staff screens already load. No separate RPC.
- `apps/web/src/lib/capabilities.tsx`: `useCapabilities(payload)` and
  `<Capability name="texting" of={payload} otherwise={...}>`. Staff screens get the payload from
  `useLocationCapabilities(slug)`.

To add one:

1. Add a key to `private.location_capabilities` in a new migration (copy the function body from the
   latest migration that defines it).
2. Add the name to `CAPABILITIES` and `capabilitiesOf` in `capabilities.tsx`.
3. Gate the screens with `<Capability>` or `useCapabilities`. Do not read entitlements in a screen.
4. Add a pgTAP assertion beside `supabase/tests/tenancy/location_capabilities.test.sql`.

Why one database-owned list: per-screen entitlement reads let each screen disagree (the phone field
promised texts on a plan with none), and a plan table in the web app would duplicate the resolver and
could not follow a deployment's own plans.
