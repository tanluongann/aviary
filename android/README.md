# Aviary for Android

A **Trusted Web Activity** around `https://aviary.example.com`: a real installed APK that still uses
Chrome's engine, so the existing Better Auth session, passkeys (1Password / Google Password Manager),
cookies, voice input and downloads all work exactly as in Chrome. No second UI, no WebView fork.

This build is per tenant: the origin is passed at build time as `-PaviaryHost=<domain>` (or the
`AVIARY_DOMAIN` environment variable / repository variable; it defaults to `aviary.example.com`) and
fills the manifest's `DEFAULT_URL` and https intent filter. The signing certificate fingerprint is in
`public/.well-known/assetlinks.json`. A different tenant gets its own `applicationId`, URL, Asset
Links entry and signing key.

## Build

The APK is built in GitHub Actions:

- `.github/workflows/release.yml` (a `v<version>` tag or manual version) builds the signed APK for
  that version and attaches it to the GitHub Release alongside the macOS builds, checksums and
  `latest.json`. A hosted deployment's separate private CD may mirror the release to
  `https://<domain>/downloads/aviary-android-<version>.apk` (listed on `/downloads.html`).
- `.github/workflows/android.yml` is the manual smoke build whose APK is uploaded as the
  **aviary-android-apk** workflow artifact.

Both use JDK 17, Android platform/build-tools 36 and Gradle 8.11.1. The version comes from
`-PaviaryVersion=<version>` / `-PaviaryVersionCode=<code>` (default `0.3.3` / `303`; release builds
derive the code as `major*10000 + minor*100 + patch`). Locally, with JDK 17 and the SDK:

```sh
cd android
ANDROID_KEYSTORE_PATH=signing/aviary.p12 \
ANDROID_KEYSTORE_PASSWORD=… ANDROID_KEY_PASSWORD=… ANDROID_KEY_ALIAS=aviary \
gradle assembleRelease -PaviaryVersion=0.3.3 -PaviaryVersionCode=303
```

The signing key is **not in git**. The local copy is `~/.aviary-android/aviary.p12` (password in
`~/.aviary-android/password`, 0600); GitHub holds it as `ANDROID_KEYSTORE_BASE64`,
`ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_PASSWORD`, `ANDROID_KEY_ALIAS`. Losing the key means future
updates cannot overwrite the installed app (keep it in 1Password).

## What makes it an app

- **Installable APK** (`com.aviary.app`), launcher icon and splash, Chrome Custom Tab verified as a TWA
  through `https://aviary.example.com/.well-known/assetlinks.json` — no URL bar.
- **Notifications**: Web Push from the bridge (VAPID keys auto-generated in the bridge's push file,
  per-person device subscriptions) shown through Android Browser Helper's notification delegation so
  they carry Aviary's name/icon. Enable per device in **Settings → notifications**. The service worker
  skips a notice when a visible, focused Aviary window is already showing it. Works when the app is
  closed (Chrome + Play Services required).
- **Phone storage**: file attachments use `<a download>` and land in Downloads; the composer's
  paperclip opens Android's document picker; images open in Chrome where they can be saved/shared.
- **Passkeys**: Chrome's passkey provider, unchanged. Sign-in links (`Settings`/admin CLI) also work.

## Push on the bridge

`server/push.mjs` stores `{vapid, subscriptions}` in `AVIARY_PUSH_FILE` (default `data/push.json`,
0600) and sends on DSH `turn/end` (and terminal `aviary/progress` tasks) to every person with a read
grant who has a subscribed device. Routes: `GET /api/push/key`, `POST /api/push/subscribe`,
`POST /api/push/unsubscribe`, `POST /api/push/test`. On production the push file must live on the
persistent volume (`AVIARY_PUSH_FILE=/mnt/aviary_bridge_data/push.json`), or the VAPID key changes on
every deploy and existing subscriptions become invalid.

## Install on the phone

1. Open `https://aviary.example.com/downloads.html` on the phone (or download the APK from the
   GitHub Release / workflow artifact), allow installing unknown apps, and install it.
2. Open Aviary, sign in with the passkey or a one-time link.
3. Settings → **enable notifications** → Allow.

## Updates

The UI inside the Android app is **the live web app** loaded from `https://aviary.example.com`, so
every Aviary deploy reaches the phone on the next launch with no APK update. The native wrapper is a
Trusted Web Activity with no self-update code: when the wrapper version changes (new release), download
and install the newer `aviary-android-<version>.apk` from `/downloads.html` over the existing app (the
signing key is the same, so Android updates in place and keeps the web session).
