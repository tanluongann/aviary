# Aviary for Android and iOS

The native Aviary client, built with **Compose Multiplatform** (Kotlin): shared UI, models, domain rules
and networking in `composeApp/src/commonMain`, with thin Android and iOS shells. It replaces the earlier
Trusted Web Activity wrapper; the Android package stays `com.aviary.app` so it upgrades in place and keeps
the existing signing key and `assetlinks.json`.

## What it is

- **Device sign-in, not browser cookies.** The app asks the bridge for a short code, opens the bridge's
  approval page in a Chrome Custom Tab (Android) or the system browser (iOS), and polls until a signed-in
  person approves. The app receives its own revocable bearer (`avd_…`) and stores it in Android
  Keystore-backed EncryptedSharedPreferences or the iOS Keychain. The bridge stores only the token's
  SHA-256 in `AVIARY_DEVICES`; see [`docs/MULTI-USER.md`](../docs/MULTI-USER.md) §3.6.
- **The fleet and conversations.** Rail grouped by agent, notes to self, unread counts derived from the
  shared read-mark rules, attention markers, session header with status/model, transcript with safe
  Markdown, grouped tool rows, approvals, task progress, failed-turn cards with acknowledgement,
  steering/turn sending with 409 fallback, stop, close/reopen, new chat, earlier-page loading, artifacts
  sheet (Android HTML artifacts render in a locked-down WebView with an `aviary-input` bridge), and
  resumable SSE `/api/events` with reconnect reconciliation and polling fallback.
- **Settings.** Account, display name, native device list/revoke, sign-out (revokes this device),
  appearance (system/light/dark, text size, accent hue), agents in the rail, privacy mode, downloads and
  the web administration console link. The administration console is intentionally browser-only.
- **Design system.** Graphite surfaces, semantic mint/amber/rose plus the private magenta cue, OKLCH accent
  generation, Inter + Geist Mono (OFL, licences in `mobile/licenses/`), custom authored stroke icons, a
  phone tree ↔ conversation layout and an adaptive two-pane tablet layout.

**Current staging.** Core chat, notes, settings, privacy, device sign-in and Android HTML artifacts are
implemented. Still landing from the full parity plan: file picker/voice capture, inline media/PDF/video
viewers, full notes editing (rename/tags/delete/colour/private attachments), agent/user overview pages,
an iOS WKWebView artifact viewer and ASWebAuthenticationSession, and background push (foreground live
updates only). iOS is simulator/dev-first; device signing and TestFlight are deferred until Apple
Developer Program access is available.

## Build

Requirements: JDK 17, Android SDK platform/build-tools 36 (Android); Xcode 15+ on macOS for the iOS
simulator app.

```sh
cd mobile
./gradlew :composeApp:testDebugUnitTest :composeApp:assembleDebug -PaviaryHost=aviary.example.com
./gradlew :composeApp:assembleRelease -PaviaryVersion=0.4.0 -PaviaryVersionCode=400 \
  -PaviaryHost=aviary.example.com
```

The release APK lands under `composeApp/build/outputs/apk/release/`. Signing uses the same key as the
previous Android build: CI decodes `ANDROID_KEYSTORE_BASE64` to `mobile/signing/aviary.p12` and passes
`ANDROID_KEYSTORE_PATH`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Never
commit the keystore.

The iOS host is `iosApp/iosApp.xcodeproj` (scheme `iosApp`); its build phase runs
`./gradlew :composeApp:embedAndSignAppleFrameworkForXcode`. For a simulator smoke build:

```sh
cd mobile
./gradlew :composeApp:linkDebugFrameworkIosSimulatorArm64 -PaviaryHost=aviary.example.com
xcodebuild -project iosApp/iosApp.xcodeproj -scheme iosApp -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

`-PaviaryHost` (or `AVIARY_DOMAIN`) sets the Android default bridge address and is mirrored into
`Info.plist` as `AviaryDefaultBridgeURL` for iOS; users can change the bridge address on the connect
screen. Local development over plain HTTP is allowed only for `localhost`, `127.0.0.1` and `10.0.2.2`.

Workflows: `.github/workflows/ci.yml` runs Android unit tests/debug build and the iOS simulator build;
`.github/workflows/android.yml` is the signed smoke build; `.github/workflows/release.yml` attaches
`aviary-android-<version>.apk` to releases with the same `SHA256SUMS`/`latest.json` contract as before.
