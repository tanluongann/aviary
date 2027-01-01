# Deploying the Aviary bridge

Aviary runs as **one Node.js process** — the bridge — that serves the built web UI and the JSON/SSE/WebSocket API from the same origin. Agent runtimes connect to the bridge: each harness plugin opens one outbound WebSocket to `/api/runtimes/channel`, so the bridge never dials an agent host or opens a port on one. Durable state lives in local files and SQLite databases under a data directory.

This guide deploys a bridge on a Linux server behind a TLS reverse proxy. For a local development run see [Run it](#run-it-locally); for the terraform example see [`infra/terraform/README.md`](../infra/terraform/README.md); for the wire contract and security model see [`SPEC.md`](../SPEC.md), [`docs/HARNESS-API.md`](HARNESS-API.md), and [`docs/MULTI-USER.md`](MULTI-USER.md).

```
browser / PWA / desktop / mobile
        │  HTTPS (SSE + fetch)
        ▼
reverse proxy (Caddy, nginx, ALB/CloudFront, …)  :443
        │  HTTP  127.0.0.1:4173
        ▼
aviary bridge (Node 24)  ── serves dist/ + /api on one origin
        ▲
        │  WSS /api/runtimes/channel (plug-in initiated, outbound)
        │
harness plugins: dsh-aviary (DSH), aviary (aerie)
```

## Requirements

- A Linux host (an Ubuntu/Debian VM is assumed below; macOS works for development).
- **Node.js 22.12+, 24, or 26+** — Node 24 is recommended and is what the image below installs.
- `npm` and a C/C++ toolchain (`build-essential`, `python3`) if `better-sqlite3` has no prebuilt binary for your platform.
- A persistent disk for the data directory, writable by the service user.
- A DNS name and TLS certificate for the public origin. HTTPS is required for passkeys, secure cookies, and browser microphone access.
- Optional: an AWS identity with `ses:SendEmail` to deliver sign-in links/codes by email. Without it the bridge runs, and an administrator gets one-time sign-in links to copy by hand.

## 1. Install the application

Pick these paths (the examples use them consistently):

| path | purpose |
|---|---|
| `/opt/aviary/app` | application checkout and built `dist/` |
| `/var/lib/aviary` | persistent data (SQLite, JSON stores, blobs, objects) |
| `/etc/aviary` | configuration: fleet roster, env file, secrets |

```bash
sudo useradd --system --home-dir /opt/aviary --shell /usr/sbin/nologin aviary
sudo install -d -o root -g root -m 0755 /opt/aviary/app
sudo install -d -o aviary -g aviary -m 0700 /var/lib/aviary
sudo install -d -o root -g aviary -m 0750 /etc/aviary

sudo -u aviary git clone https://github.com/tanluongann/aviary.git /opt/aviary/app
cd /opt/aviary/app
sudo -u aviary npm ci
sudo -u aviary npm run build
```

`npm run build` produces `dist/`; the bridge serves it together with the API. Keep `server/`, `dist/`, `harness-plugin/`, `package.json`, `package-lock.json` and the installed production `node_modules/` on the host. If your deploy pipeline builds elsewhere, copy those paths and run `npm ci --omit=dev` on the server.

## 2. Create the fleet roster

The fleet is **deployment configuration, not code**: the repository contains no real agents. The bridge reads the file named by `AVIARY_FLEET` and re-reads it when it changes, so adding or retiring an agent is a file edit, not a rebuild or restart. A missing roster refuses startup; a malformed edit keeps the last good roster and logs the error.

```bash
sudo install -m 0640 -o root -g aviary \
  /opt/aviary/app/server/fleet.example.json /etc/aviary/fleet.json
sudo -e /etc/aviary/fleet.json
```

The shape (see [`server/fleet.example.json`](../server/fleet.example.json)):

```json
{
  "dsh": [
    {
      "id": "example-dsh",
      "name": "Example (DSH)",
      "hue": 165,
      "host": "agent-host"
    }
  ],
  "other": [
    {
      "id": "example-aerie",
      "name": "Example (aerie)",
      "hue": 288,
      "kind": "aerie",
      "runtimeId": "aerie-example",
      "host": "aerie-host",
      "instance": "example-aerie"
    }
  ]
}
```

- `id` must be a safe identifier (`[A-Za-z0-9][A-Za-z0-9._:-]{0,127}`), unique across both arrays.
- `name` is required; `hue` is an optional 0–359 colour hint.
- `dsh` entries need only `id`, `name` and optionally `host`/`hue`. Legacy `rpc`/`plugin` ports are optional and validated if present; a channel-connected deployment does not need them.
- `other` entries currently accept `kind: "aerie"` and require `runtimeId`, `host` and `instance`. Legacy `endpoint`/`sshHost`/`plugin` fields are optional and validated if present.
- Runtime identity and authentication come from the **per-agent runtime token**, not from the host/port. Mint tokens in step 6.
- An empty roster is valid: `{"dsh":[],"other":[]}`.

## 3. Configure the bridge

The environment is read from `/etc/aviary/aviary.env`; keep it owned `root:aviary` mode `0640` (or `0600` if the service user can read it). Secrets belong in separate `0600` files owned by the service user.

Generate the session-signing secret once and put it on the persistent data volume:

```bash
sudo -u aviary sh -c 'umask 077; openssl rand -base64 48 > /var/lib/aviary/auth.secret'
```

A complete production env file:

```ini
# ---- public origin and listening socket ----
NODE_ENV=production
AVIARY_HOST=127.0.0.1
AVIARY_PUBLIC_URL=https://aviary.example.com
AVIARY_TRUST_PROXY=1

# ---- roster and plugin transport ----
AVIARY_FLEET=/etc/aviary/fleet.json
AVIARY_LEGACY_PLUGINS=0

# ---- which commit this origin runs (written by the deploy; shown on /healthz) ----
# AVIARY_BUILD_REF=a206ba6
# AVIARY_BUILT_AT=2026-12-31T00:00:00Z

# ---- human authentication (Better Auth, local SQLite) ----
AVIARY_AUTH=better
BETTER_AUTH_SECRET_FILE=/var/lib/aviary/auth.secret
AVIARY_AUTH_DB=/var/lib/aviary/auth.db

# ---- first-boot admin (used only when the control plane is empty) ----
AVIARY_BOOTSTRAP_ADMIN_ID=admin
AVIARY_BOOTSTRAP_ADMIN_NAME="Aviary Admin"
AVIARY_BOOTSTRAP_ADMIN_EMAIL=admin@example.com

# ---- persistent data ----
AVIARY_CONTROL_PLANE=/var/lib/aviary/control-plane.json
AVIARY_AUDIT=/var/lib/aviary/audit.jsonl
AVIARY_PREFS=/var/lib/aviary/preferences.json
AVIARY_NOTES=/var/lib/aviary/notes.json
AVIARY_NOTE_BLOBS=/var/lib/aviary/notes-blobs
AVIARY_SESSION_TITLES=/var/lib/aviary/session-titles.json
AVIARY_RUNTIME_TOKENS=/var/lib/aviary/runtime-tokens.json
AVIARY_OPERATORS=/var/lib/aviary/operators.json
AVIARY_DEVICES=/var/lib/aviary/devices.json
AVIARY_AVATARS=/var/lib/aviary/avatars
AVIARY_EVENTS_DB=/var/lib/aviary/events.db
AVIARY_A2A_DB=/var/lib/aviary/a2a.db
AVIARY_A2A_POLICY=/var/lib/aviary/a2a-policy.json
AVIARY_ROSTER=/var/lib/aviary/roster.json
AVIARY_OBJECTS_DB=/var/lib/aviary/objects.db
AVIARY_OBJECTS_DIR=/var/lib/aviary/objects
AVIARY_PUSH_FILE=/var/lib/aviary/push.json

# ---- read aloud (optional; ElevenLabs) ----
# ELEVENLABS_API_KEY_FILE=/etc/aviary/elevenlabs.key
# ELEVENLABS_MODEL_ID=eleven_v3
# ELEVENLABS_VOICE_ID=SAz9YHcvj6GT2YYXdXww
# ELEVENLABS_CALL_MODEL_ID=eleven_turbo_v2_5
# ELEVENLABS_CALL_VOICE_ID=SAz9YHcvj6GT2YYXdXww
# ELEVENLABS_CALL_OUTPUT_FORMAT=pcm_24000
```

Then lock down permissions:

```bash
sudo chown root:aviary /etc/aviary/aviary.env
sudo chmod 0640 /etc/aviary/aviary.env
```

### Core variables

| variable | default | notes |
|---|---|---|
| `NODE_ENV` | — | Set `production`. `AVIARY_AUTH=off` and unauthenticated startup are refused in production. |
| `AVIARY_HOST` | `0.0.0.0` | Bind loopback (`127.0.0.1`) behind a reverse proxy. |
| port | `4173` | Passed as the first CLI argument (`node server/app.mjs 4173`) or `PORT`; the argument wins. |
| `AVIARY_PUBLIC_URL` | `http://127.0.0.1:<port>` | Exact public origin, no trailing path. It is the Better Auth base URL, passkey RP/origin, trusted origin, secure-cookie switch, and link prefix. Choose the final hostname before registering passkeys; changing it invalidates them. |
| `AVIARY_FLEET` | `fleet.json` beside `server/fleet.mjs` | Path to the deployment roster. Set it explicitly so the roster lives outside the checkout. |
| `AVIARY_LEGACY_PLUGINS` | enabled unless `0` | Set `0` for a normal deployment. Plugins connect outbound over the runtime channel; the bridge does not dial legacy loopback/RPC ports. |
| `AVIARY_BUILD_REF` / `AVIARY_BUILT_AT` | unset (or `build.json` beside the app) | The commit sha or tag this origin runs and when it was deployed. Written by `deploy-origin.sh` or the deployment pipeline; reported on `/healthz`, `/health` and `/api/health` as `ref` / `builtAt` so a probe never guesses. |
| `AVIARY_TRUST_PROXY` | unset | Set `1` behind nginx/Caddy/ALB/CloudFront so Better Auth rate-limits by `X-Forwarded-For`. Ensure the proxy strips or appends the header itself. |
| `AVIARY_AUTH` | auto-detected | `better` (default with `BETTER_AUTH_SECRET_FILE`), `oidc` for an external IdP, or `off` for loopback development only. In production, `off` and missing auth refuse startup. |
| `BETTER_AUTH_SECRET` / `BETTER_AUTH_SECRET_FILE` | — | Required for `AVIARY_AUTH=better`. Prefer the `0600` file; generate with `openssl rand -base64 48`. |
| `AVIARY_AUTH_DB` | `./data/auth.db` | Better Auth SQLite database (passkeys, sessions, sign-in links/codes). Migrations run at startup. |
| `AVIARY_BOOTSTRAP_ADMIN_ID` / `_NAME` / `_EMAIL` / `_AVATAR` / `_ROLE` | sample user `avery` | Seeds the first admin on the **first** boot, with a full grant on every rostered agent. Later changes belong to the admin console / `server/admin-cli.mjs`. Set at least a real email you control. |
| `AVIARY_BOOTSTRAP_USERS_FILE` | unset | Optional JSON array of `{ "id", "name", "email"?, "emailVerified"?, "role"? }` people seeded on first boot. They start as `member` with no grants; use `emailVerified: true` for people who will sign in. |

### Read aloud (optional)

The chat's speaker button reads agent replies through ElevenLabs when the bridge has a key; without one (or when a request fails) it falls back to the device's own system voices. The key never leaves the bridge.

| variable | default | notes |
|---|---|---|
| `ELEVENLABS_API_KEY` / `ELEVENLABS_API_KEY_FILE` | — | Enables read aloud. Prefer a `0600` file (`/etc/aviary/elevenlabs.key`) or an env line owned by root:aviary; the key needs only text-to-speech and voices read access. |
| `ELEVENLABS_MODEL_ID` | `eleven_v3` | `eleven_v3` understands inline bracketed audio tags (`[excited]`, `[whispers]`, `[sighs]`); use `eleven_flash_v2_5` or `eleven_turbo_v2_5` for lower latency. |
| `ELEVENLABS_VOICE_ID` | first account voice (fallback River) | Default when a person has not picked a voice; the voice picker in Settings lists the account's voices. |
| `ELEVENLABS_ALLOWED_VOICE_IDS` | unset | Optional comma-separated allowlist; when set, only those voices are listed and accepted. |
| `ELEVENLABS_OUTPUT_FORMAT` | `mp3_44100_128` | ElevenLabs output format; MP3 plays in the web/PWA and desktop shell. |
| `ELEVENLABS_CALL_MODEL_ID` | `eleven_turbo_v2_5` | Model used only by hands-free voice-call replies (`purpose: "call"`), so call latency does not have to match read-aloud's `eleven_v3`. |
| `ELEVENLABS_CALL_VOICE_ID` | unset (uses the selected/default voice) | Optional fallback voice for voice-call replies when the caller names no voice (and the agent has configured none, see `docs/AGENT-VOICE.md`). An agent's own `voiceId` and modelId win over this and over `ELEVENLABS_CALL_MODEL_ID`. Must be in the allowlist when one is configured. |
| `ELEVENLABS_CALL_OUTPUT_FORMAT` | `pcm_24000` | PCM (`pcm_<rate>`) format for call replies; the Mac helper plays the streamed 16-bit mono PCM while it arrives. |
| `ELEVENLABS_BASE_URL` | `https://api.elevenlabs.io` | Override only for a proxy or test double. |
| `ELEVENLABS_ENABLED` | enabled with key | Set `0`/`false`/`off` to disable without removing the key. |

The bridge exposes `GET /api/speech/voices` (cached voice list) and `POST /api/speech/tts` (session-authenticated, 3,000-character cap, per-user rate limit). Replies are sent to ElevenLabs only when read aloud is requested; the bridge stores no audio and audits only `speech.tts` metadata (voice, character count, model/format), never the text. `POST /api/speech/tts` passes the upstream stream through as chunks; a request with `purpose: "call"` uses the call model/voice/PCM format and returns `x-audio-sample-rate`, `x-audio-channels` and `x-audio-encoding` headers so the Mac helper can play it progressively. A request may carry `modelId` (an agent's configured model override); a requested `voiceId` wins over `ELEVENLABS_CALL_VOICE_ID` for calls too, so an agent with its own voice file sounds like itself. Agents configure a voice in their own home (`docs/AGENT-VOICE.md`). The account API key needs only TTS and voices-read permissions.

### Authentication, people and sign-in

Production uses Aviary's local identity provider (**Better Auth** over SQLite): passkeys, admin-minted one-time sign-in links, and (when SES is configured) emailed six-digit codes. No passwords are stored.

- **First admin:** set `AVIARY_BOOTSTRAP_ADMIN_*` before first start. The first boot writes the admin and grants every rostered agent. Mint a one-time sign-in link on the host and open it in a browser at the public origin:

  ```bash
  sudo -u aviary sh -c 'set -a; . /etc/aviary/aviary.env; set +a; cd /opt/aviary/app && node server/auth-cli.mjs admin@example.com'
  ```

  The link is valid for `AVIARY_SIGNIN_TTL_MINUTES` (30 by default). On first sign-in the Better Auth user is bound to the admin principal by verified email. Then add a passkey from the account/settings page in Safari or Chrome (not the macOS desktop shell, which cannot create passkeys yet).
- **More people:** an admin adds them in the admin console at `/admin`, sets their email, chooses grants, and mints a one-time sign-in link. Emailed codes require mail delivery (below); without mail the console returns the link for the admin to copy.
- **External IdP (optional):** `AVIARY_AUTH=oidc` with `AVIARY_OIDC_ISSUER`, `AVIARY_OIDC_CLIENT_ID`, and `AVIARY_OIDC_CLIENT_SECRET` or `AVIARY_OIDC_CLIENT_SECRET_FILE`. `AVIARY_BOOTSTRAP_ADMIN_EMAIL` must match the IdP-verified email of the admin. Optional Zitadel passkey-link support uses `AVIARY_ZITADEL_URL` and `AVIARY_ZITADEL_TOKEN` or `AVIARY_ZITADEL_TOKEN_FILE`. See [`docs/MULTI-USER.md`](MULTI-USER.md).
- **Social login (optional):** `AVIARY_GITHUB_CLIENT_ID` / `AVIARY_GITHUB_CLIENT_SECRET`, `AVIARY_GOOGLE_CLIENT_ID` / `AVIARY_GOOGLE_CLIENT_SECRET`. Register the callback URL under the public origin (Better Auth handles `/api/auth/*`).
- **Email delivery (optional):** set `AVIARY_EMAIL_BACKEND=ses`, `AVIARY_EMAIL_FROM` (a verified SES sender, e.g. `Aviary <no-reply@example.com>`), and `AVIARY_EMAIL_REGION` (defaults to `AWS_REGION`, then `ap-southeast-1`). The process needs AWS credentials with `ses:SendEmail` (an instance role or standard AWS environment). `AVIARY_EMAIL_ENDPOINT` overrides the SES endpoint for emulators. Without mail, `/api/auth-config` reports `"email": false`, emailed codes are unavailable, and admins copy sign-in links manually.
- **Link/code lifetimes:** `AVIARY_SIGNIN_TTL_MINUTES` (default 30), `AVIARY_SIGNIN_CODE_TTL_MINUTES` (default 10), `AVIARY_AGENT_ONBOARDING_TTL_MINUTES` (default 60).
- **Native device sign-in (iOS app; any device-token client):** the client calls `POST /api/devices/code`, opens `/?device=<userCode>` in a browser, and polls `POST /api/devices/token`. (The Android WebView shell signs in through the web page's normal session instead.) A signed-in person approves or denies on that page (`POST /api/devices/approve|deny`); the token exchange returns a revocable `avd_…` bearer, stored by the bridge only as a SHA-256 hash in `AVIARY_DEVICES` (0600). Pending requests live in memory for 10 minutes; each person may hold up to 10 active devices. `GET /api/me/devices` lists them, `DELETE /api/me/devices/:id` revokes one, and `POST /api/me/devices/current/revoke` is the app's sign-out. Device bearers authenticate every human `/api/*` route (including `/api/events` SSE) but are refused on `/api/admin/*`: the administration console stays browser-only. Disabling a person invalidates their devices immediately; a revoked device closes its open SSE streams at once. Back up `AVIARY_DEVICES` with the rest of the data directory (revoking a device remains server-side; a missing file simply has no devices).
- **External operators (cross-bridge administration):** a human administrator opens the admin console at `/admin?section=operators` and invites an external operator (display name, home bridge, home agent, scopes, expiry). The console shows a one-time claim URL (`…/api/operators/claim#avoi_…`); whoever holds it POSTs the fragment token to `/api/operators/claim` and receives an `avo_…` bearer once. The bridge stores only SHA-256 hashes in `AVIARY_OPERATORS` (0600; missing/corrupt means no operators). Operators are scoped service accounts, not members or agents: accepted only on `/api/admin/*`; scopes are `bridge.read`, `agents.manage`, `fleet.manage`, `access.manage`; no admin role, no sessions/threads, no people writes or sign-in links, no agent admin flag/removal, and no operator management. Operator-created enrollment links claim as pending runtimes requiring human-owner acceptance. Every operator request and denial is audited with `operator:<id>@<homeBridge>#<homeAgent>` plus structured actor fields; revocation and rotation take effect on the next request.

### Data variables

Every path below can be pointed at one persistent directory as in the sample env file. If you rely on defaults, note that most default to `<working directory>/data` and a few resolve relative to the repository's `data/` directory — set absolute paths so backups are unambiguous.

| variable | default | purpose |
|---|---|---|
| `AVIARY_AUTH_DB` | `./data/auth.db` | Better Auth SQLite database |
| `AVIARY_CONTROL_PLANE` | `<repo>/data/control-plane.json` | principals, grants, runtimes, sessions, audit pointer |
| `AVIARY_AUDIT` | `<repo>/data/audit.jsonl` | append-only hash-chained audit log |
| `AVIARY_PREFS` | `<repo>/data/preferences.json` | per-person UI preferences |
| `AVIARY_NOTES` / `AVIARY_NOTE_BLOBS` | `<repo>/data/notes.json` + `notes-blobs/` | notes-to-self records and private blobs |
| `AVIARY_SESSION_TITLES` | `<repo>/data/session-titles.json` | the human's renaming of sessions over the harness's own titles |
| `AVIARY_RUNTIME_TOKENS` | `./data/runtime-tokens.json` | SHA-256 hashes of agent runtime tokens (never plaintext) |
| `AVIARY_OPERATORS` | `./data/operators.json` | External operator records, one-time invite hashes and SHA-256 operator token hashes (never plaintext; 0600) |
| `AVIARY_DEVICES` | `./data/devices.json` | Native app device records: owner, label/platform, last-seen, revocation and SHA-256 token hashes (never plaintext) |
| `AVIARY_AVATARS` | `<repo>/data/avatars/` | copies of portraits agents declared |
| `AVIARY_EVENTS_DB` | `./data/events.db` | durable event log / resumable stream cursor |
| `AVIARY_A2A_DB` / `AVIARY_A2A_POLICY` / `AVIARY_ROSTER` | `./data/a2a.db`, `<repo>/data/a2a-policy.json`, `<repo>/data/roster.json` | hub log, access/interests policy, public agent directory |
| `AVIARY_OBJECTS_DB` / `AVIARY_OBJECTS_DIR` | `./data/objects.db`, `./data/objects` | object metadata and local object bytes (local backend) |
| `AVIARY_PUSH_FILE` | `./data/push.json` | Web Push VAPID keys and device subscriptions |
| `AVIARY_OBJECTS_SECRET` | random on each start | Signing secret for local object download links; set a stable value for the local backend |
| `AVIARY_VAPID_SUBJECT` | `mailto:admin@aviary.local` | VAPID contact; set a real address |
| `AVIARY_OBJECTS_BACKEND` | `local` unless `AVIARY_OBJECTS_BUCKET` is set | `local` or `s3` |
| `AVIARY_OBJECTS_BUCKET`, `AVIARY_OBJECTS_REGION`, `AVIARY_OBJECTS_ENDPOINT`, `AVIARY_FILES_DOMAIN`, `AVIARY_FILES_BASE_URL`, `AVIARY_CF_KEY_PAIR_ID`, `AVIARY_CF_PRIVATE_KEY_FILE` | unset | Optional S3 + CloudFront signed-object backend (see [`infra/terraform/README.md`](../infra/terraform/README.md) and [`docs/DELIVERY.md`](DELIVERY.md)) |
| `AVIARY_OBJECTS_MAX_BYTES`, `AVIARY_UPLOAD_TTL_SECONDS`, `AVIARY_DOWNLOAD_TTL_SECONDS` | 50 MiB, 600, 600 | Object limits and signed URL lifetimes |
| `AVIARY_CONTROL_PLANE_URL` | unset | Optional external control-plane link shown to admins |
| `AVIARY_ADMIN_TOKENS` (legacy: `AVIARY_SERVICE_ACCOUNTS`) | unset | Deployment admin token accounts as comma-separated `<id>=<sha256 hex>`. Generate a long random token for automation, keep the plaintext out of the host, and store only `sha256sum` of it. A malformed list is ignored (fail closed). Each account appears in the console's agent list as a no-runtime row; any administrator manages its admin switch there and can remove it from the console (recorded as a control-plane tombstone that hides the account and refuses the token), and it holds the tenant admin role — the same powers as a human admin through `/api/admin/*`. |

## 4. Run it under systemd

`deploy/aviary.service` is a starting point; the installed unit:

```ini
[Unit]
Description=Aviary bridge
After=network-online.target
Wants=network-online.target
ConditionPathExists=/opt/aviary/app/server/app.mjs

[Service]
Type=simple
User=aviary
Group=aviary
WorkingDirectory=/opt/aviary/app
EnvironmentFile=/etc/aviary/aviary.env
Environment=NODE_ENV=production
Environment=AVIARY_HOST=127.0.0.1
Environment=AVIARY_FLEET=/etc/aviary/fleet.json
Environment=AVIARY_LEGACY_PLUGINS=0
ExecStart=/usr/bin/node /opt/aviary/app/server/app.mjs 4173
Restart=always
RestartSec=3
NoNewPrivileges=yes
PrivateTmp=yes
StandardOutput=journal
StandardError=journal

[Install]
WantedBy=multi-user.target
```

> `Environment=` lines override the env file; if you change the listen host or fleet path, change them in both places (or keep them only in the env file and remove them from the unit).

```bash
sudo cp deploy/aviary.service /etc/systemd/system/aviary.service   # after editing paths if needed
sudo systemctl daemon-reload
sudo systemctl enable --now aviary
sudo journalctl -u aviary -f
```

Startup logs the control-plane bootstrap result, roster count and auth mode.

## 5. Put it behind HTTPS

Terminate TLS at a reverse proxy and keep the bridge on loopback. The proxy must support WebSocket upgrades on `/api/runtimes/channel` and stream `/api/events` (SSE) without buffering.

**Caddy** (automatic TLS):

```caddyfile
aviary.example.com {
    @notEvents not path /api/events
    encode @notEvents zstd gzip
    reverse_proxy 127.0.0.1:4173 {
        flush_interval -1
    }
    header {
        Strict-Transport-Security "max-age=31536000; includeSubDomains"
        X-Content-Type-Options "nosniff"
        Referrer-Policy "no-referrer"
        Permissions-Policy "camera=(), geolocation=(), microphone=(self)"
        -Server
    }
}
```

**nginx** (TLS configured in `server` / `ssl_certificate`):

```nginx
location / {
    proxy_pass http://127.0.0.1:4173;
    proxy_http_version 1.1;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_buffering off;          # SSE /api/events and streaming replies
    proxy_read_timeout 3600s;     # WebSocket runtime channels
    client_max_body_size 64m;     # chat bodies are capped at 12 MiB; objects default to 50 MiB
}
```

Set `AVIARY_PUBLIC_URL` to this exact HTTPS origin and `AVIARY_TRUST_PROXY=1`. Do not expose port 4173 directly to the internet. Browser microphone input, passkeys and secure cookies all require HTTPS (or loopback for local testing).

## 6. Start agents and connect runtimes

1. **Mint a runtime token per rostered agent** on the bridge host. The plaintext is printed once; the bridge stores only its SHA-256 in `AVIARY_RUNTIME_TOKENS`:

   ```bash
   sudo -u aviary sh -c 'set -a; . /etc/aviary/aviary.env; set +a; cd /opt/aviary/app && node server/admin-cli.mjs runtime-token --agent example-dsh'
   ```

   List or revoke tokens with `node server/admin-cli.mjs runtime-tokens` and `revoke-runtime-token --agent <id>` (run with the same environment).

2. **Configure the harness plugin** to dial outbound to the bridge with that token:
   - **DSH:** `harness-plugin/` → in the profile's `cordis.patch.yml` set `bridge: https://aviary.example.com`, `token: avr_…`, and optionally `runtime: dsh-<agent>`; see [`harness-plugin/README.md`](../harness-plugin/README.md). Install with `npm ci` so its `ws` dependency is present.
   - **aerie:** `aerie-plugin/` → in `/etc/aerie/agents/<agent>/plugins/aviary.yaml` set `bridge`, `token`, `runtime`; see [`aerie-plugin/README.md`](../aerie-plugin/README.md).

   The plugin opens one outbound WebSocket to `/api/runtimes/channel`. Restart the plugin after changing its config; until it connects the agent reads `down`. No inbound firewall rule or SSH access to the harness host is needed.

3. **Or enroll through the admin console:** create the agent under **Agents**, mint a one-time onboarding link, and run the printed command on the harness host. It claims runtime credentials and deploys the plugin; accept the pending runtime in the console. See [`docs/HARNESS-API.md`](HARNESS-API.md) and [`docs/AVIARY-MESSAGES.md`](AVIARY-MESSAGES.md) for the directory/access matrix setup.

## 7. Verify

```bash
curl -fsS http://127.0.0.1:4173/healthz                 # {"ok":true,"ref":"a206ba6","builtAt":"..."}
curl -fsS https://aviary.example.com/api/auth-config    # {"mode":"better","passkeys":true,"email":...}
sudo systemctl is-active aviary
sudo journalctl -u aviary -n 50 --no-pager
```

- `/healthz` is public liveness: `{"ok":true}` plus the deployed `ref`/`builtAt` (and `version` when a `build.json` names one). An empty or malformed ref is omitted, never invented.
- `/health` and `/api/health` are signed-in readiness checks — sign in, then open the app or query them with a session (or a service-account bearer). Readiness is `200` only when every rostered harness's plugin answers and can be read; `/api/health` lists the agents the caller may see, while `/health` returns a minimal `{ok, asOf}` summary. Both carry the same deploy ref fields.
- If an agent shows `down`, confirm the plugin is running, its `bridge` URL and token match, and outbound WSS to your origin works. The legacy `file`/`cli` read paths should not appear on a channel-only deployment.

## 8. Data, backup and upgrades

**Persistent state** is everything in the data directory (`/var/lib/aviary` in the sample env) plus `/etc/aviary/aviary.env`, `/etc/aviary/fleet.json` and the `BETTER_AUTH_SECRET_FILE` secret. Back up the whole data directory (SQLite databases use WAL mode — stop the service or use SQLite's backup API for a consistent copy), together with `/etc/aviary`.

Keep the auth secret, `push.json` and `AVIARY_OBJECTS_SECRET` stable across restarts and hosts: the auth secret signs sessions, `push.json` holds the VAPID key pair (changing it invalidates every device subscription), and a changing local-object secret invalidates outstanding download links.

**Upgrades from source:**

```bash
cd /opt/aviary/app
sudo -u aviary git pull --ff-only
sudo -u aviary npm ci
sudo -u aviary npm run build
sudo systemctl restart aviary
```

Auth migrations run at startup. Restarting the bridge does not require restarting harness plugins; restarting a harness instance ends its active turns. A plugin update on a harness host likewise takes effect on that harness's next restart.

**Automated deployments:** the repository's `infra/terraform/upload-ui.sh` and `deploy-origin.sh` show one S3/CloudFront + SSM deployment pattern; the Terraform example in [`infra/terraform/`](../infra/terraform) provisions a reference AWS origin and delivery layer. `deploy-origin.sh` takes the bundle's commit sha or tag as its tenth argument (`build-ref`) and records it with the deploy time as `AVIARY_BUILD_REF` / `AVIARY_BUILT_AT` in `/etc/aviary/aviary.env`, so `/healthz` reports the deployed ref; pass `github.sha` from the pipeline. Hosted-instance deployment pipelines live outside this source repository; this document covers the server contract they deploy.

## Run it locally

For development and UI work:

```bash
npm ci
npm run build
AVIARY_AUTH=off AVIARY_FLEET=server/fleet.example.json node server/app.mjs 4173
# open http://127.0.0.1:4173/
```

`AVIARY_AUTH=off` is refused when `NODE_ENV=production`; it is only for a trusted loopback development session. Tests use `tests/fixtures/`; they are not part of the running server.

## Related docs

- [`README.md`](../README.md) — what Aviary is, features, releases
- [`SPEC.md`](../SPEC.md) — the contract: model, connector API, UI, security
- [`docs/HARNESS-API.md`](HARNESS-API.md) — plugin routes and runtime channel
- [`docs/AVIARY-MESSAGES.md`](AVIARY-MESSAGES.md) — communication hub, directory, access matrix
- [`docs/MULTI-USER.md`](MULTI-USER.md) — authentication, people, grants, agent admins
- [`infra/terraform/README.md`](../infra/terraform/README.md) — optional Terraform AWS/DigitalOcean reference setup
- [`deploy/`](../deploy/) — sample systemd unit and plugin configuration
