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
- **The fleet and conversations.** Rail grouped by agent with search and `#tag` filters, notes to self,
  pinned sessions, pull-to-refresh, closed/hidden rules, unread counts derived from the shared read-mark rules, attention
  markers, session header with status/model, transcript with safe Markdown, grouped tool rows,
  approvals, task progress, failed-turn cards with acknowledgement, steering/turn sending with 409
  fallback, stop, close/reopen, pin, new chat, earlier-page loading, and resumable SSE `/api/events`
  with reconnect reconciliation, foreground in-app notices and polling fallback.
- **Composer and media.** Drafts, failed-send recovery, paperclip file picker with bridge upload tickets
  (or inline base64 for notes), inline image/audio previews, and a persisted per-conversation content
  panel with tabs for artifacts and attachments: images, audio, video, PDF, Markdown, text and HTML.
  HTML runs in a locked-down platform WebView with no external network loads and the narrow
  `aviary-input` bridge. Attachments share/save through the Android Sharesheet or iOS share sheet.
  Voice input supports transcript (dictation into the draft), voice note (record and send) and, on
  iOS, both together (recording plus its words). It respects harness capabilities (`audioInput` vs a
  files-only fallback) and a 120-second cap.
- **Notes to self.** Full CRUD: create, open, send text/files/voice, rename, edit tags (including
  `nsfw`/`intimate` for public-mode privacy), delete with confirmation, per-note colour, and artifact
  tabs. A note is the same session-shaped object as a chat, private to its owner.
- **Agent and user pages.** Agent overview with presence, runtimes, attention/open/closed counts, tag
  editing (where the harness allows it), search, and closed/system/attention filters. User overview
  with display-name editing, facts, search, and every human conversation across the fleet. The admin
  console remains browser-only and opens from Settings.
- **Settings.** Account, display name, native device list/revoke, sign-out (revokes this device),
  appearance (system/light/dark, text size, accent hue), voice mode, agents in the rail, privacy mode,
  downloads and the web administration console link.
- **Design system.** Graphite surfaces, semantic mint/amber/rose plus the private magenta cue, OKLCH accent
  generation, Inter + Geist Mono (OFL, licences in `mobile/licenses/`), custom authored stroke icons, a
  phone tree ↔ conversation layout and an adaptive two-pane tablet layout.

**Platform notes.** Android uses Chrome Custom Tabs for device approval, SpeechRecognizer/MediaRecorder
for voice, and a sandboxed WebView for HTML. iOS hosts a small Swift bridge (`HostBridge.swift`) for
UIDocumentPicker, UIActivityViewController, SFSpeechRecognizer/AVAudioEngine/AVAudioRecorder, AVPlayer,
PDFKit and WKWebView; device approval opens in the system browser and returns to the app. iOS is
simulator/dev-first; device signing and TestFlight are deferred until Apple Developer Program access
is available. Background push (FCM/APNs) is deferred by design (foreground SSE updates only); the
agent page does not yet list hub-only A2A threads (those stay in the admin web console).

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
