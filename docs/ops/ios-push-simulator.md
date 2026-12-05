# iOS staff app: push in the simulator

Proves a staff alert reaches QueueThat Staff (`com.queuethat.staff`) and that tapping it opens the
screen the payload names. `simctl push` delivers to the simulator directly, so no APNs key is
involved. The simulator still issues a device token, so registering for alerts works end to end
against a local stack.

## Run it

1. Build and install the app: see [apps/ios/README.md](../../apps/ios/README.md), then
   `xcodebuild -project apps/ios/ios/App/App.xcodeproj -scheme App -sdk iphonesimulator
   -destination 'id=<device>' -derivedDataPath apps/ios/ios/DerivedData build` and
   `xcrun simctl install <device> apps/ios/ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app`.
2. Sign in as staff, open **More**, turn on **Alerts on this device** and allow notifications. A row
   appears in `app.staff_push_devices` with `platform = 'ios'`.
3. Send the app to the background (Home), then:
   ```bash
   xcrun simctl push <device> com.queuethat.staff docs/ops/ios/staff-push.apns
   ```
4. The banner shows and the icon badge reads 2. Tapping it opens the app on the Inbox tab.

![Banner over another app](../assets/ios-push-banner.png)

![The tap lands on /staff?tab=inbox](../assets/ios-push-tap.png)

## Findings (iPhone 17 simulator, iOS 26.5, Xcode 27.2, Capacitor 9.1)

| Check | Result |
| --- | --- |
| Alerts on this device | Registers a token through `api.register_staff_device` |
| Alert while the app is in the background | Shown, with the app icon and title |
| Badge from `aps.badge` | Set on the icon with no app code |
| Tap opens the app on the payload's `url` | Yes: `/staff?tab=inbox` opens Inbox |
| Alert while the app is open | Not shown: Capacitor's default. The live queue already updates |
| Permission prompt | iOS asks once. After "Don't Allow", `registerPush` returns `denied` without asking again (unit test) |

- **Payload contract.** The server sends `url` beside `aps`, as
  `packages/providers/src/apns/channel.ts` builds it. `tapTarget` opens it only when it is a
  `/staff` path; anything else opens `/staff`. Keep `aps.alert` generic: no guest names or contact
  details on a lock screen.
- **Entitlement.** APNs issues no token without `aps-environment`, in the simulator too, so the app
  ships `App.entitlements` with `development`. A release build needs `production` and a paid team.
- **Token case.** Capacitor reports the token in uppercase hex and the server accepts lowercase, so
  the bridge lowercases it.
- **Not covered here.** `simctl push` skips APNs, so a server sending through APNs needs a real
  device, a paid team and an APNs key. See [ios-app-release-checklist.md](ios-app-release-checklist.md).
- **Edge Function CORS.** The app's origin is `capacitor://localhost`. The functions staff use
  (`invite-staff`, `export-data`, `pair-device`, `whatsapp-templates-sync`, `domain-check`) answer
  `Access-Control-Allow-Origin: *`, so they accept it. `public-join` and `payment-intent` reflect
  only the app's own origin and verified custom domains; they are guest-only and the staff app does
  not call them.
- **Sign-in CAPTCHA.** When the build sets `VITE_AUTH_TURNSTILE_SITE_KEY`, the Turnstile widget
  runs on `capacitor://localhost`. The site key's hostname list has to allow `localhost`, or
  sign-in fails in the app.

Real-device results (sign-in, tabs, Call next, Undo on an iPhone): [ios-device-pass.md](ios-device-pass.md).
