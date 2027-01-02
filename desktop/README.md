# Aviary for macOS

The desktop shell around the bridge. It is a **client, not a second backend**: the window loads a
tenant's bridge URL with the same cookies, SSE, microphone and content-panel behaviour as the
browser. There is no local server and no SSH forward.

```
Aviary.app  ──HTTPS──▶  tenant's bridge (e.g. aviary.example.com)  ◀──WSS──  agents
```

Aviary is self-hosted per tenant, so the app has **no baked-in backend**. The first launch asks for
the bridge address; the choice is saved locally and can be changed later from **Aviary → Change
Server…**. The address is the tenant.

## Run on this laptop

```sh
cd desktop
npm install
npm start
```

On first run the app shows **Connect to your bridge**. Enter the tenant's origin, for example this
deployment's public bridge:

```
https://aviary.example.com
```

For development, skip the dialog with:

```sh
AVIARY_URL=http://127.0.0.1:4173 npm start
```

A packaged build stores the chosen origin in
`~/Library/Application Support/Aviary/settings.json`:

```json
{ "url": "https://aviary.example.com" }
```

Only the origin is stored — no path, query or credentials. The app validates the address by reading
the bridge's public `/api/auth-config` before saving; a non-Aviary or sign-in-less host is refused.

## Signing in

The window is the bridge's own sign-in page. A signed build can use the macOS passkey sheet (including
1Password) through Apple's credential-provider extension; an unsigned local build cannot — macOS
requires a provisioning profile with Associated Domains for that path. Until then:

- **Email me a sign-in code** on the sign-in window: enter your Aviary email, receive a six-digit code
  from the bridge (SES), and type it in. This is the reliable door inside the desktop shell and needs
  no OS passkey prompt.
- the passkey button can use a phone/security key through the hybrid (QR) flow, or
- **Aviary → Sign In with Link…** (`⌘⇧L`) accepts a one-time Better Auth link. The admin mints it (the
  admin CLI or People page); paste it, and the session lands in the app's own cookie jar.

The session persists in Electron, so this is a one-time bootstrap per install.

## What the shell does

- loads the bridge in a hardened Chromium window (`contextIsolation`, `sandbox`, no Node)
- hides the title bar and leaves room in the rail for the traffic lights (`is-desktop` class)
- opens a session in its own window (the chat header's window button or **Aviary → New Window**, `⌘⇧N`):
  the main process keeps a registry of BrowserWindows; the new window loads the session's route URL on
  the same origin and shares the Electron session (cookies, login, local SQLite/blob cache). Each window
  runs the web app independently against the bridge; the tray, dock badge, menu and notifications are
  shared main-process services, and turn-end notices are de-duplicated across windows.
- tray title and dock badge show unread messages only: the unread count, or a bullet for unread activity with no new message (decisions waiting and work in flight appear in the tray tooltip, not as badge numbers)
- finish/fail notifications while the window is in the background
- global `⌘K` opens the command palette (the page's own shortcut)
- one instance; closing the window keeps Aviary in the tray, `⌘Q` quits
- first-run tenant connection and **Change Server…** for self-hosted bridges
- **Save**, **Share** and **drag out as a file** for chat attachments and content documents: the save
  dialog, the macOS share sheet (`ShareMenu`), and a native file drag to Finder, with bytes read in the
  main process through the authenticated session (cached `aviary-blob://` files are read from the
  local store). Shared and dragged files are written to short-lived `aviary-share-*` / `aviary-drag-*`
  temp directories cleaned up after a day; a drop into Finder copies the temp file and leaves the
  original content untouched. Files can also be dropped in from Finder/Explorer onto the chat composer
  (attached when the harness takes files) or the content panel (opened as local preview tabs).
- native macOS dictation for the chat mic: when the composer needs words, the renderer records the
  clip, converts it to a 16 kHz mono WAV and sends it through preload IPC; the main process launches
  the bundled `AviarySpeech.app` helper through LaunchServices (`open -W -n … --args --file … --out …`).
  The helper wraps `SFSpeechRecognizer` + `SFSpeechURLRecognitionRequest`, prefers on-device recognition
  when supported and returns one JSON line. On macOS 26+ it uses `SpeechAnalyzer`/`SpeechTranscriber`
  first (on-device, and it does not depend on the system Siri & Dictation switch); older macOS and
  unsupported locales fall back to `SFSpeechRecognizer`. The audio never leaves the Mac; Aviary hosts
  no transcription backend. The browser/PWA keeps Web Speech. The first dictation asks for Speech
  Recognition permission (System Settings → Privacy & Security → Speech Recognition).
- native macOS read-aloud and hands-free barge-in: `AviarySpeech.app` also runs as a long-lived
  session over a per-process Unix socket (`--session <socket>`). The desktop main process writes
  ElevenLabs audio bytes to a temp file and sends `speak`; the helper plays them through
  `AVAudioEngine` with voice processing enabled (macOS acoustic echo cancellation), so the
  microphone does not hear Aviary's own voice. While speaking it listens for the system speech
  activity event (macOS 14+; an energy VAD fallback on 13), stops the reply when the human starts
  talking, and streams the microphone into `SpeechAnalyzer`/`SpeechTranscriber` on macOS 26+ (or
  `SFSpeechAudioBufferRecognitionRequest` on older macOS), on-device. Partial words stream to the composer; the final pause sends the words
  plus a 16 kHz mono WAV voice note (or leaves them in the field in `transcript` mode); a bare
  "stop"/"cancel" only interrupts the reading. The helper requests Microphone and Speech Recognition
  permission together when its session starts. On macOS 26+ streaming barge-in uses
  `SpeechAnalyzer`/`SpeechTranscriber` as well, so it works without the Siri & Dictation switch.
- **voice call mode** (Mac app): selecting **voice call** from the mic's drop arrow changes the linked
  toggle to a phone icon; pressing it starts a hands-free call over the same helper (`call_start`) and
  the button pulses with the chat's accent colour, pressing it again ends the call (no right-side
  stop control on the call bar). The helper keeps listening while idle and while the agent is thinking, captures a
  turn on speech activity, and sends the transcript as a text-only session message marked `voice: true`
  (no WAV attachment); the helper stays open for an interruption, and a new spoken turn interrupts the
  pending turn. New agent replies are auto-read through the bridge's ElevenLabs call stream
  (`purpose: "call"`, PCM 24 kHz, progressive playback with `speak_stream_*` helper commands into the
  voice-processing AVAudioEngine); barge-in stops playback and captures the next turn. The composer
  collapses to a small control square (mic + chevron); the voice-note/transcript/both choice and
  "voice call" live in the popover. The browser/PWA keeps HTML audio + system voices and
  push-to-interrupt.
- optional **Open at Login** in the tray menu
- **Check for Updates… / Restart to Update** in the app and tray menus; a staged shell update installs
  when Aviary quits (see *Updates and releases* below)
- `AVIARY_SCREENSHOT=/tmp/shot.png` captures the window and quits (development only)

## Local persistence (Electron-owned)

Like VS Code (`state.vscdb` SQLite in userData) and ZCode (`node:sqlite` DatabaseSync + filesystem
store), the app keeps its own durable cache under `~/Library/Application Support/Aviary/local/`:

- `aviary.db` — SQLite (`node:sqlite` in Electron's Node 24): key/value cache for the fleet, session
  lists, transcript windows, content-panel tabs, preferences, read marks and the event cursor. The
  frontend's storage door (`src/lib/localStore.ts`) uses it when `window.aviaryDesktop.kv` exists,
  migrates existing localStorage keys on first read, and falls back to localStorage in the browser.
- `blobs/` — content-addressed filesystem cache for pictures, audio, video and documents. The main
  process fetches media once through the session's authenticated Chromium network stack and serves
  it on `aviary-blob://media/<id>` (with HTTP Range support), so `<img>`, `<audio>`, `<video>` and
  fetched artifact/document tabs load from disk after the first view instead of an expiring signed
  URL. Evicted LRU when over the byte budget. Blob cache deliberately persists across sign-out for
  now; only explicit app data removal clears it.

The renderer stays sandboxed: `preload.cjs` exposes the kv methods, the two media cache methods and
the narrow `saveFile`/`share`/`speech.transcribe`/`speech.play`/`speech.stop`/`speech.onEvent` invokes; all SQLite and file access is in
`local-store.mjs` and the transfer helpers in `main.mjs` (save dialog, share temp files, the temporary
16 kHz WAV and result JSON for speech). The `AviarySpeech.app` helper bundle has its own Info.plist and
is signed ad hoc with the app.

## Build

```sh
npm run pack   # ad-hoc signed .app in release/mac-arm64/
npm run dist   # dmg + zip
```

The build is arm64 for this laptop. Electron 45.7, electron-builder 26, macOS 13+.

`npm start`, `pack` and `dist` first run `scripts/build-speech.cjs` (requires Xcode Command Line Tools /
`swiftc`): it compiles `native/speech.swift` into the arm64 `AviarySpeech.app` helper, copies
`native/Info.plist` (including `NSSpeechRecognitionUsageDescription` and `NSMicrophoneUsageDescription`), ad-hoc signs it and embeds the
bundle at `Contents/Resources/native/AviarySpeech.app` (`native/bin/` is gitignored build output). The
app's own Info.plist declares the speech and microphone usage strings; the helper bundle carries its
own copy. `scripts/after-pack.cjs` re-signs the helper bundle and then the app ad hoc. Without it the
app keeps Electron's linker signature (identifier `Electron`, Info.plist unbound), and macOS refuses
its notifications — `addRequest not allowed: net.aviary.desktop`. A Developer ID, once configured, is
applied after the hook and replaces the ad-hoc signature; the helper bundle needs the same identity for
a notarized build. An ad-hoc repack changes the code signature, so macOS keeps the old notification
authorization: toggle **System Settings → Notifications → Aviary → Allow notifications** off and on once
after a repack to re-bind it, or the Dock badge is silently dropped even though `dock.setBadge` reads
back the value.

Signing and notarization need an Apple Developer ID and App ID:

```sh
export CSC_LINK=/path/to/DeveloperIDApplication.p12
export CSC_KEY_PASSWORD=…
export APPLE_ID=…
export APPLE_APP_SPECIFIC_PASSWORD=…
export APPLE_TEAM_ID=…
npm run dist
```

`assets/entitlements.mac.plist` carries the JIT, audio-input and network-client entitlements. For
platform passkeys (the macOS sheet), the build additionally needs:

- an App ID with **Associated Domains**, and a provisioning profile embedded at
  `Contents/embedded.provisionprofile`
- `com.apple.developer.associated-domains` with
  `webcredentials:aviary.example.com` (the tenant's public host)
- `com.apple.application-identifier` matching the profile
- an `apple-app-site-association` file at
  `https://<host>/.well-known/apple-app-site-association` listing `<TEAM_ID>.net.aviary.desktop`
- `app.configureWebAuthn({ platformPasskeys: true })` in `main.mjs`; for a development-signed build,
  append `?mode=developer` to the associated domain and run `swcutil developer-mode -e true`

None of that is wired yet because the first build is unsigned.

## Updates and releases

The shell is its own updater — no electron-updater, no Squirrel and no update server. The tenant's
origin is the feed:

```
https://<bridge-origin>/downloads/latest.json
https://<bridge-origin>/downloads/Aviary-<version>-arm64-mac.zip
https://<bridge-origin>/downloads/Aviary-<version>-arm64.dmg
https://<bridge-origin>/downloads/aviary-android-<version>.apk
https://<bridge-origin>/downloads/SHA256SUMS
```

`latest.json` names the current version and its artifacts with **relative** links and SHA-256
checksums (`mac.zip`, `mac.zipSha256`, `mac.dmg`, `mac.dmgSha256`, `android.apk`, `android.sha256`,
`android.versionCode`). The updater (`desktop/updater.mjs`) accepts only same-origin HTTPS links (plain
HTTP only on loopback for local testing), downloads the zip with a 512 MiB ceiling, verifies the
SHA-256, unpacks it with `ditto`, checks the bundle identifier (`net.aviary.desktop`) and version with
`plutil`, and verifies the code signature with `codesign --verify --deep --strict`. The verified app
is staged under `~/Library/Application Support/Aviary/updates/<version>/extracted/Aviary.app`.

- A packaged app checks 5 s after launch and every 6 h, and the menu has **Check for Updates…**. A
  newer version downloads in the background and posts a notification (**Restart to Update** installs
  immediately and relaunches; a normal quit installs the staged update silently).
- Installation is a detached `/bin/sh` script: it waits for the old process to exit, moves the running
  bundle aside to `Aviary.app.previous-<pid>`, moves the staged bundle into place, clears quarantine,
  deletes the backup and optionally reopens the app. If the move fails the previous app is restored and
  the error is written to `updates/install-update.log`.
- `AVIARY_UPDATE_URL` overrides the feed directory (e.g. `http://127.0.0.1:4173/downloads` for local
  tests); it must still be same-origin with its manifest.
- The app is **ad-hoc signed** until a Developer ID is configured. A new build carries its own valid
  ad-hoc signature so the verification passes, but macOS still shows Gatekeeper's first-launch prompt
  for a DMG downloaded from a browser (System Settings → Privacy & Security → Open Anyway). Swapping the
  bundle also needs the install location to be writable by the signed-in user (`/Applications` is for
  admins; otherwise move Aviary to `~/Applications`).

Releases are built by `.github/workflows/release.yml` when a `v<version>` tag is pushed (or manually
with a version). It builds the macOS arm64 DMG/zip (`npm run dist`) and the signed Android APK, writes
`SHA256SUMS` and `latest.json`, and publishes them as a **GitHub Release** on this repository. A hosted
deployment's private deployment CD may mirror the same release under
`https://<domain>/downloads/` (served by its app bucket/CloudFront) so the self-hosted updater finds
`latest.json`; that mirroring is outside this repository. Bump `desktop/package.json` (and
`package-lock.json`) and `mobile/composeApp/build.gradle.kts`'s default version when cutting a release,
commit, tag, and push the tag. The UI deploy script (`upload-ui.sh`) excludes `downloads/*` from its
`--delete` sync, so instance UI deploys never prune the release mirror.

The web app loads live from the origin, so its UI updates on the next deploy with no installer. The
macOS shell and the native Android app (`mobile/`, Compose Multiplatform) ship their own packages and
need a new installer/APK for native changes; Android still reads the bridge live over the device-token
API.

## Not in this shell yet

- a bridge-issued app token in Keychain (the public-door path; system-browser sign-in then Bearer on
  `/api/*` and `/events`)
- Developer ID signing and notarization (the updater works with ad-hoc signatures, but Gatekeeper
  still asks on first download)
- universal/Intel builds
- social OAuth completed in-window (the flow opens in the system browser; GitHub/Google are not
  configured on this deployment yet)
