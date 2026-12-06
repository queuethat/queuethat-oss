# iOS staff app: what remains before a real device and the App Store

The app builds, signs in and registers for alerts in the simulator
([ios-push-simulator.md](ios-push-simulator.md)). Everything below needs a paid Apple Developer
account or a production setting, and is done once by the account holder.

## 1. Enrollment

- [ ] Enroll in the Apple Developer Program (organization enrollment needs a D-U-N-S number;
      approval can take weeks).
- [ ] Note the 10-character Team ID from Membership details.
- [ ] Register the App ID `com.queuethat.staff` with the **Push Notifications** capability.

## 2. Signing and the `aps-environment` entitlement

- [ ] In Xcode, `apps/ios/ios/App/App.xcodeproj` → target App → Signing & Capabilities: choose the
      paid team, keep automatic signing.
- [ ] `App/App.entitlements` holds `aps-environment = development`. Xcode writes `production` into
      archives for TestFlight and the App Store; check the archive's entitlements before uploading.
- [ ] A free personal team cannot sign Push Notifications: for a 7-day test install on a phone,
      build with an empty entitlements file and expect no alerts.
- [ ] Bump `version` in `apps/ios/package.json` and `MARKETING_VERSION` together (a unit test
      fails if they differ), and raise `CURRENT_PROJECT_VERSION` for every upload.

## 3. APNs key and server secrets

- [ ] Create an APNs auth key (Keys → +, Apple Push Notifications service). Download the `.p8`
      once; Apple does not show it again.
- [ ] Set `APNS_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_BUNDLE_ID` as described in
      [staff-push.md](staff-push.md). Set `APNS_ENV=sandbox` while testing development builds;
      leave it unset for TestFlight and App Store builds.
- [ ] On a real device, turn on Alerts on this device, then trigger a guest join and confirm the
      alert arrives through APNs and its tap opens the right tab.

## 4. Build configuration

- [ ] Build the bundle with production `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`,
      `VITE_PUBLIC_URL` and, if used, `VITE_SENTRY_DSN` (`pnpm --filter @qm/ios sync`). The meta
      CSP is generated from these.
- [ ] Turnstile: if `VITE_AUTH_TURNSTILE_SITE_KEY` is set, add `localhost` to the site key's
      hostnames in Cloudflare, or sign-in fails inside the app ([turnstile.md](turnstile.md)).
- [ ] Wallet passes need a Pass Type ID and certificate from the same paid team
      ([wallet-pass.md](wallet-pass.md)).

## 5. TestFlight

- [ ] Create the app in App Store Connect with bundle id `com.queuethat.staff`.
- [ ] Xcode → Product → Archive → Distribute App → App Store Connect.
- [ ] Answer export compliance (standard HTTPS only).
- [ ] Add internal testers, install from TestFlight and repeat the simulator checks on a phone:
      sign-in, the four tabs, Call next and Undo, alerts and their taps.

## 6. App Review

- [ ] Create a reviewer demo account: a staff member of a demo organization with a populated
      queue, signed in by password. Put its email and password in App Review Information, not in
      the repository.
- [ ] Review notes: the app is for staff of businesses already using QueueThat; setup and billing
      happen on the web and the app shows no prices or purchase links.
- [ ] Privacy nutrition label and a privacy policy URL; screenshots for 6.9-inch and 6.5-inch
      iPhones.
