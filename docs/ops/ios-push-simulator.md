# iOS staff app: push in the simulator

Proves an alert reaches QueueThat Staff (`com.queuethat.staff`) and that tapping it hands the
`target` and `visit_id` to the web layer, where `onNotificationTap` in `@qm/native` turns them into
a tab. No Apple account, certificate or APNs key is involved: `simctl push` delivers to the
simulator directly.

## Run it

1. Build and install the app: see [apps/ios/README.md](../../apps/ios/README.md), then
   `xcodebuild -project apps/ios/ios/App/App.xcodeproj -scheme App -sdk iphonesimulator
   -destination 'id=<device>' -derivedDataPath apps/ios/ios/DerivedData build` and
   `xcrun simctl install <device> apps/ios/ios/DerivedData/Build/Products/Debug-iphonesimulator/App.app`.
2. Open the app and allow notifications. Until the web app calls `registerPush` after sign-in,
   ask from Safari's Web Inspector console: `Capacitor.Plugins.PushNotifications.requestPermissions()`.
3. Send the app to the background (Home), then:
   ```bash
   xcrun simctl push <device> com.queuethat.staff docs/ops/ios/staff-push.apns
   ```
4. The banner shows, the icon badge reads 3, and tapping the banner opens the app.

![Banner on the home screen](../assets/ios-push-banner.png)

Tapping it delivered `pushNotificationActionPerformed` with the payload's custom keys at the top
of `notification.data`, which is the shape `tapTarget` reads:

![Tap data received in the web view](../assets/ios-push-tap.png)

## Findings (iPhone 17 simulator, iOS 26.5, Xcode 27.2, Capacitor 9.1)

| Check | Result |
| --- | --- |
| Alert while the app is in the background | Shown, with the app icon and title |
| Badge from `aps.badge` | Set on the icon with no app code |
| Tap opens the app and reaches JS | Yes; `target` and `visit_id` arrive in `notification.data` |
| Alert while the app is open | Not shown: Capacitor's default. The live queue already updates |
| Permission prompt | iOS shows it once. After "Don't Allow", `registerPush` returns `denied` without asking again (unit test) |

- **Payload contract.** Put `target` (`queue`, `today` or `inbox`) and `visit_id` beside `aps`, not
  inside it. Keep `aps.alert` generic: no guest names or contact details on a lock screen.
- **Not covered here.** `simctl push` skips APNs, so the device token, the `aps-environment`
  entitlement and a server sending through APNs need a real device and an APNs key. That is the
  next step once signing is set up.
- **Edge Function CORS.** The app's origin is `capacitor://localhost`. The functions staff use
  (`invite-staff`, `export-data`, `pair-device`, `whatsapp-templates-sync`, `domain-check`) answer
  `Access-Control-Allow-Origin: *`, so they accept it. `public-join` and `payment-intent` reflect
  only the app's own origin and verified custom domains; they are guest-only and the staff app does
  not call them.
- **Sign-in CAPTCHA.** When the build sets `VITE_AUTH_TURNSTILE_SITE_KEY`, the Turnstile widget
  runs on `capacitor://localhost`. The site key's hostname list has to allow `localhost`, or
  sign-in fails in the app.
