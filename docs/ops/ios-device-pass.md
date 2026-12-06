# iOS staff app: real-device pass

Run on 2026-12-05 on an iPhone 12 (`RKAD iPhone`), signed with a free personal team, against the
local stack on the Mac over Wi-Fi. A local XCUITest target drove the app; it is not committed.
Push is out of scope here: a free team cannot sign `aps-environment`, so the device build is the
S1 shell. See [ios-push-simulator.md](ios-push-simulator.md) for push.

## Result

| Check | Result | Evidence |
| ----- | ------ | -------- |
| Password sign-in | Pass | 01, 02 |
| Sign out | Pass | test run |
| Emailed code sign-in | Pass | 03, 04 |
| Session kept across relaunch | Pass | every later run started signed in |
| Today, Inbox, More, Queue tabs | Pass | 05 to 07 |
| Add guest with the keyboard up | Pass | 08 |
| Call next, then Undo | Pass | 09, 10 |
| Light and dark | Pass in the simulator | sim-light, sim-dark |
| Keep-awake over 2 minutes | Not provable on this phone | see below |

## Findings

- The code screen said "open the link in this browser". The app has no browser to open it in.
  Fixed on `feat/ios-console-keep-awake`: the app asks for an emailed code.
- `keepAwake` and `haptic` existed in `@qm/native` but nothing called them. That branch keeps the
  staff console awake and taps lightly on a successful Call next.
- Auto-Lock on the test phone is set to Never, so idling 2 minutes proves nothing. Changing it is
  a setting on the owner's phone, so the hook's unit test covers it instead.
- More shows "This browser cannot receive alerts" on the S1 build, which has no push plugin. With
  the bridge build it shows the device toggle (simulator).
- The keyboard toolbar covers the field under the focused one. iOS scrolls the focused field
  into view, so this is expected.
- Shots 01 to 04 come from an earlier build that still showed a debug log strip at the bottom.

## Running it again

1. Build the app for the phone from `feat/ios-capacitor-scaffold` (no push entitlement) with
   `VITE_SUPABASE_URL` set to the Mac's LAN address, and allow that address in the bundle's CSP.
2. Enable UI Automation on the phone (Settings > Developer), keep it unlocked and on the same
   Wi-Fi.
3. The test runner may not reach the Mac's Mailpit ("Local network prohibited"). Read the code on
   the Mac and pass it to the code-entry test as `TEST_RUNNER_QM_CODE`.

## Screenshots

| | | |
| - | - | - |
| ![Sign in](../assets/ios-device/01-sign-in.png) | ![Password keyboard](../assets/ios-device/02-password-keyboard.png) | ![Code requested](../assets/ios-device/03-code-requested.png) |
| ![Code entered](../assets/ios-device/04-code-entered.png) | ![Today](../assets/ios-device/05-today.png) | ![Inbox](../assets/ios-device/06-inbox.png) |
| ![More](../assets/ios-device/07-more.png) | ![Add guest keyboard](../assets/ios-device/08-add-guest-keyboard.png) | ![Called, Undo offered](../assets/ios-device/09-called-undo.png) |
| ![After Undo](../assets/ios-device/10-after-undo.png) | ![Simulator light](../assets/ios-device/sim-light.png) | ![Simulator dark](../assets/ios-device/sim-dark.png) |
