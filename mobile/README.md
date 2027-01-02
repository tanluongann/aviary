# Aviary for Android and iOS

The mobile clients live in `mobile/`:

- **Android** (`androidApp/`) is a small native **WebView shell** around the live web client. The web UI
  is loaded straight from the bridge, so every web feature and every web deploy arrives immediately; the
  shell adds the native integration around it (safe areas, themed system bars, system Back through web
  history, file uploads, downloads, native share, microphone permission, external-browser links and a
  native bridge-address screen). The package stays `com.aviary.app` and keeps the existing signing key,
  so it upgrades the previous Android builds in place.
- **iOS** (`composeApp/` + `iosApp/`) remains the native **Compose Multiplatform** client with a SwiftUI
  host and native platform bridges. It uses the bridge's device-code sign-in and revocable `avd_…`
  bearer.

## Android: WebView shell (`androidApp/`)

- **The whole web app.** `MainActivity` loads the bridge origin in a single WebView with JavaScript, DOM
  storage, cookies and the standard mobile viewport. The web client is responsive, so the phone tree,
  conversation, content panel, notes, agent/user pages, settings, admin link and all current web
  features are exactly the deployed web version.
- **Native chrome.** The shell runs edge-to-edge with safe-area padding; an injected document-start
  script reports the web page's actual background and light/dark scheme so status/navigation bar colours
  and icon contrast follow the web theme (including the in-app theme switch). System Back follows WebView
  history (closing the content panel, then leaving a conversation), and exits at the root.
- **Files and media.** `<input type=file>` opens the Android document picker (single or multiple). HTML
  `download` links — including the web client's blob-based downloads — are streamed in chunks through a
  native bridge and saved via MediaStore into Downloads (or the app download folder on Android 7–9);
  http(s) downloads go through `DownloadManager` with the WebView session cookies. `navigator.share` is
  backed by the Android Sharesheet (files via FileProvider, links as text). Blob links opened from the
  content panel (for example a PDF's "open original") are handed to an installed viewer app.
- **External links and admin console.** Links outside the bridge origin, and `/admin` / `/downloads.html`
  new-window links, open in the system browser; same-origin app links stay in the WebView. OIDC sign-in
  redirects from `/api/auth/login` are allowed inside the WebView until the bridge origin returns.
- **Voice and audio modes.** A native audio bridge (`AudioBridge` + `AviaryAudioService`) backs
  `window.aviaryDesktop.speech` for the web client, so all audio modes work without WebView's missing
  Web Speech / unreliable MediaRecorder path:
  - **voice** records a 16 kHz mono WAV with `AudioRecord`;
  - **transcript** uses the platform `SpeechRecognizer` with live partials;
  - **both** records the WAV and transcribes it with the recognizer's file audio source on Android 13+
    (older devices keep the voice note);
  - **voice call** runs continuous recognition, streams bridge ElevenLabs PCM into `AudioTrack`, and
    monitors an echo-cancelled `AudioRecord` for barge-in while replying. The call bar, pulsing toggle,
    captions and stop/interrupt behaviour are the deployed web UI.
  A foreground service (`foregroundServiceType="microphone|mediaPlayback"`, notification with End)
  keeps calls and recordings alive when the app is backgrounded; `RECORD_AUDIO` is requested natively.
  Pushes into the web client use the same `capture_*` / `call_*` events as the macOS speech contract.
- **Bridge address.** The default origin comes from `-PaviaryHost` / `AVIARY_DOMAIN`. If a load fails,
  a native screen lets the person correct the address and retry; the value is remembered. Debug builds
  allow plain HTTP for localhost/127.0.0.1/10.0.2.2; release builds are HTTPS-only.
- **WebView security.** File access from file URLs is off, mixed content is refused, third-party cookies
  are off, and the native JavaScript bridge refuses file/download/share/open calls from pages outside
  the bridge origin. External browser launches are limited to http(s), mailto, tel and sms.
- **Known WebView limits.** Inline PDF rendering and passkey/Web Share support depend on the device's
  Android System WebView; the web client's email-code sign-in remains available, PDF "open original"
  opens a native viewer, and share is bridged natively.

## iOS: native Compose Multiplatform client (`composeApp/`, `iosApp/`)

- **Device sign-in, not browser cookies.** The app asks the bridge for a short code, opens the bridge's
  approval page in the system browser, and polls until a signed-in person approves. The app receives its
  own revocable bearer (`avd_…`) and stores it in the iOS Keychain. The bridge stores only the token's
  SHA-256 in `AVIARY_DEVICES`; see [`docs/MULTI-USER.md`](../docs/MULTI-USER.md) §3.6.
- **The fleet and conversations.** Rail grouped by agent with search and `#tag` filters, notes to self,
  pinned sessions, pull-to-refresh, closed/hidden rules, unread/attention rules, safe Markdown,
  approvals, progress, failed-turn cards, steering/turn sending, stop, close/reopen, chat rename, new
  chat, earlier pages and resumable SSE with reconnect reconciliation and foreground notices. A pinned
  shelf resolves chat and note pins in the person's pin order.
- **Schedules.** The “scheduled in this conversation” strip shows next fire, cadence and last delivery
  (including the explicit `no next fire` warning), and the agent page carries the agent's schedule list
  with links to bound sessions.
- **Composer and media.** Drafts, failed-send recovery, document picker uploads, persisted per-session
  content tabs (images, audio, video, PDF, Markdown, text, HTML artifacts in a sandboxed WebView),
  native share sheet, and voice input (voice note, transcript, or both) through the Swift speech/audio
  bridge.
- **Notes, pages and settings.** Notes CRUD, notes pin/close with the same closed filter and private lock
  label as chats, agent/user pages, appearance (system/light/dark, text size, accent hue), voice mode,
  native device list/revoke, privacy mode, downloads and the web admin link. Note-scoped state shares
  the web/macOS `note:notes|<id>` key so pins, colour and sensitivity stay in sync.
- **Platform notes.** iOS hosts `HostBridge.swift` for UIDocumentPicker, UIActivityViewController,
  SFSpeechRecognizer/AVAudioEngine/AVAudioRecorder, AVPlayer, PDFKit and WKWebView. iOS is
  simulator/dev-first; device signing and TestFlight are deferred until Apple Developer Program access is
  available. Background push (FCM/APNs) is deferred by design; the agent page does not yet list hub-only
  A2A threads (those stay in the admin web console). Read-aloud and voice calls are not in iOS yet
  (voice work is tracked separately).

## Build

Requirements: JDK 17 and Android SDK platform/build-tools 36 for Android; Xcode 15+ on macOS for the iOS
simulator app.

```sh
cd mobile
# Android WebView shell (debug APK under androidApp/build/outputs/apk/debug/)
./gradlew :composeApp:testDebugUnitTest :androidApp:assembleDebug -PaviaryHost=aviary.example.com

# Signed release APK (same signing key as previous Android builds)
./gradlew :composeApp:testDebugUnitTest :androidApp:assembleRelease \
  -PaviaryVersion=0.4.0 -PaviaryVersionCode=400 -PaviaryHost=aviary.example.com
```

For a local plain-HTTP bridge pass a full origin, e.g.
`-PaviaryHost=http://10.0.2.2:4173`. Signing uses the existing key: CI decodes
`ANDROID_KEYSTORE_BASE64` to `mobile/signing/aviary.p12` and passes `ANDROID_KEYSTORE_PATH`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. Never commit the keystore.

The iOS host is `iosApp/iosApp.xcodeproj` (scheme `iosApp`); its build phase runs
`./gradlew :composeApp:embedAndSignAppleFrameworkForXcode`. For a simulator smoke build:

```sh
cd mobile
./gradlew :composeApp:linkDebugFrameworkIosSimulatorArm64 -PaviaryHost=aviary.example.com
xcodebuild -project iosApp/iosApp.xcodeproj -scheme iosApp -configuration Debug \
  -sdk iphonesimulator -destination 'generic/platform=iOS Simulator' CODE_SIGNING_ALLOWED=NO build
```

`-PaviaryHost` (or `AVIARY_DOMAIN`) sets the Android default bridge origin and is mirrored into
`Info.plist` as `AviaryDefaultBridgeURL` for iOS.

Workflows: `.github/workflows/ci.yml` runs the shared Compose unit tests plus the Android debug shell build
and the iOS simulator build; `.github/workflows/android.yml` is the signed Android smoke build;
`.github/workflows/release.yml` attaches `aviary-android-<version>.apk` to releases with the same
`SHA256SUMS`/`latest.json` contract as before.
