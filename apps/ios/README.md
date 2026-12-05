# QueueThat Staff for iOS

A Capacitor shell around `apps/web`, bundled into the app (no remote URL) and pointed at one API by
build-time `VITE_*` values. Bundle id `com.queuethat.staff`. Simulator only for now.

```bash
# The API the app talks to: https, or the local stack on loopback for simulator work.
export VITE_SUPABASE_URL=... VITE_SUPABASE_ANON_KEY=...
pnpm --filter @qm/ios sync   # builds apps/web into www/, pins the CSP, runs `cap sync ios`
pnpm --filter @qm/ios open   # opens Xcode; or build with xcodebuild -scheme App -sdk iphonesimulator
```

- `scripts/bundle-web.ts` drops the self-host `/config.js` hook and writes the CSP into a meta tag:
  the API over https and wss, the Sentry ingest host, and Turnstile only when
  `VITE_AUTH_TURNSTILE_SITE_KEY` is set.
- The session lives in UserDefaults (`@qm/native`), not localStorage, which iOS may clear.
- The web view is inset to the safe area; light and dark follow the system.
- Bump `version` in `package.json` and `MARKETING_VERSION` in Xcode together; the bundle sends it as
  `VITE_NATIVE_VERSION` for the update-required check.
- `ios/App/CapApp-SPM/Package.swift` is rewritten by `cap sync`; commit what it writes.
