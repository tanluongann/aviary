# Aviary — multi-user architecture (draft)

**Status.** Draft for review, 2026-12-09. It extends SPEC §2.7 (principals and grants), §3.7
(enrollment), §5.9 (onboarding), §6 (deployment) and answers §10 q8 (sign-in). On approval the
decisions fold back into SPEC; this file then becomes the implementation reference.

**Phase 1 implemented and deployed (2026-12-10).** The human side of this draft exists in the bridge:
`server/control-plane.mjs` (principals, grants, server-side sessions, hash-chained audit, bootstrap),
`server/oidc.mjs` (discovery, PKCE, token exchange, RS256/JWKS verification), and the `/api/auth/*`
routes plus per-route grants in `server/app.mjs`. `/api/me` is the session principal; `AVIARY_AUTH=off`
is the loopback dev/test door and is **refused when `NODE_ENV=production`**. Bootstrap
(`AVIARY_BOOTSTRAP_ADMIN_*`) creates **Avery Quinn** as admin with an explicit grant on every fleet
agent; the admin role also covers agents added later. The frontend turns a 401 into a sign-in door;
passkey setup and sign-out live on the person's **profile** page. Deployed live at `ffc8e56`
(`index-DIKG_zXR.js`); the sign-in page and the IdP fetch retries landed in `ecb0113`
(`index-Iw6buQPS.js`). The Zitadel service account still has `Org Owner` (cleanup pending), and the
passkey on the human Zitadel user is still to be registered.

**Phase 2 implemented and deployed (2026-12-10): people and grants.** The admin API
(`GET/POST /api/admin/people`, `PATCH /api/admin/people/:id`,
`PUT/DELETE /api/admin/agents/:agentId/grants/:principalId`), the Aviary **People** page (Settings →
administration, also in the command palette), and `server/admin-cli.mjs`
(`people`, `agents`, `grants`, `add-person`, `update-person`, `grant`, `revoke`) are in place. A
principal may carry `emailVerified: true` asserted by an admin; `bindPrincipal` accepts the IdP's
verified email **or** that assertion, so a pre-created person can bind even before the IdP has verified
the address. The server still enforces the grant on every harness route; the page and the CLI write the
same control-plane store. Members cannot see the page or the admin API.

**Phase 3 implemented locally (2026-12-10): agent enrollment (DSH).** The admin creates a registry agent
on the **Agents** page (`POST /api/admin/agents`; its id must be the DSH profile name) and mints a
one-time link (`POST /api/admin/agents/:id/enrollments`) shown as
`node harness-plugin/enroll.mjs "https://<host>/enroll#<token>" --port <plugin-port> --rpc <rpc-port>`.
The link is 1 h, single-use, hashed at rest, and revokes older unused links for the same agent. The
operator runs the command on the Aviary host; the plugin reads its own `/describe` and posts the token
plus endpoint to `POST /api/enroll`, which stores a **pending** runtime and a per-runtime secret
(returned once, written 0600 by the script). The runtime does nothing until the admin **accepts** it on
the Agents page; then the control-plane overlay merges it into `fleet()` — `fleet.json` is never edited.
The plugin reports `dsh-<profile>`, so a runtime that does not match the agent's profile is refused.
One runtime per agent for now, DSH only; the secret is stored but not yet enforced on unrelated calls —
mTLS is the next hardening step (§4.4).

**2026-12-18: autonomous agent onboarding.** The Agents page is merged into the console's **roster**.
Enrollment now hands the agent a temporary onboarding link (`https://<host>/api/onboarding#<token>`) rather
than an operator command: `GET /api/onboarding` as HTML (or JSON when the client prefers JSON; legacy
`/enroll` still works) explains the protocol, and the agent runs the bootstrap `enroll.mjs` from
`/api/onboarding/enroll.mjs`. The bootstrap claims the link at
`POST /api/onboard`, which activates the runtime and mints its runtime channel token (older tokens are
revoked), installs the DSH plugin into the profile from the runtime-token-protected plugin bundle,
writes the 0600 `aviary-enroll.json` (which the plugin reads when explicit bridge/token config is
absent), and verifies the first Aviary directory call. The legacy `/api/enroll` pending-runtime flow
remains for compatibility; the access and interest matrices are now one combined matrix in the console.

**2026-12-20: smooth human and agent onboarding.** People are created in one console action: the admin
enters the name and email the person gave them, picks target agents (grants default to open + message),
and `POST /api/admin/people` creates the person, writes the grants and mints a one-time Better Auth
magic sign-in link. With SES configured (`AVIARY_EMAIL_BACKEND=ses`, `AVIARY_EMAIL_FROM`,
`AVIARY_EMAIL_REGION`) the link is emailed; the response always carries the link plus
`emailed`/`emailError`, so an admin can copy it when mail is unavailable. `AVIARY_SIGNIN_TTL_MINUTES`
sets the link lifetime (30 by default). The person carries `invitedAt` until the first sign-in binds
them. `POST /api/admin/people/:id/passkey-link` (path kept for compatibility) resends by the same path;
both remain human-admin only. On the agent side, creating an agent also mints its onboarding link, and
`enroll.mjs` inspects the link and installs the plugin via `POST /api/onboarding/plugin` **before**
claiming it at `POST /api/onboard`: a missing DSH profile or failed plugin install leaves the one-time
link unused and retryable. The console shows the latest link's state (`ready|used|expired|revoked`)
without exposing its token; `AVIARY_AGENT_ONBOARDING_TTL_MINUTES` sets the lifetime (60 by default).

**2026-12-22: the onboarding link is the whole self-deploy run.** The lead, guide, inspect and claim
responses now carry the full plan: connect the plugin, test the channel (`aviary.mjs agents`), set the
agent's appearance (`aviary-theme.json` plus a portrait beside it), and announce success in a new
Aviary chat with the administrator (`aviary.mjs send user:<admin-id> … --purpose onboarding`). The
claim response names the administrator who minted the link as `announce.to`; claiming ensures the
agent→administrator access cell exists so the announcement is admitted, while the existing admin role
already gives the administrator the read grant on the new agent. `enroll.mjs` prints the exact paths
and command for the profile it installed into. The agent's console row now carries the client's
presence dot (green reachable / red disconnected), and the agents page scrolls its list and detail
pane independently.

**2026-12-22: agent lifecycle and onboarding UI.** An administrator (human or agent) can disable or
re-enable any agent from its console details panel (`PATCH /api/admin/agents/:id {status}`).
A disabled agent stays in the console with its identity and grants but disappears from the client
tree, readiness, directory and matrix; its runtime channel socket closes, its runtime tokens are
refused, and its admin authority is suspended until re-enabled. Removing
(`DELETE /api/admin/agents/:id`) is for registry agents only: it deletes the registry
identity, principal, grants, runtimes, enrollment links and roster profile and revokes runtime
tokens. Deployment roster agents are disable-only because the deployment owns their definitions; a
deployment admin token account can be removed from the console, which records a control-plane
tombstone that hides the account and refuses its token even while the environment still names its
hash. The onboarding card is separate from runtime, shows a visible phase checklist
(link, claimed, connected, agent follow-through), offers copy-link and copy-command, and the
standalone onboarding page follows the client's tokens, typography, logo and light/dark schemes.
The agent details panel also shows that agent's own slices of the access & interests matrix: the
`from` slice (who it may message and the topics it expects from each peer) and the `to` slice (who
may message it and what each peer expects from it), including channel-off and read-grant notes, with
an action to open the full matrix. The Users section mirrors the same grammar: a person's details
carry the same from/to matrix slices, a link-style sign-in card (with copy-link fallback), agent
access grants, and a status & removal card — active/disabled via a switch and removal with inline
confirmation (`PATCH`/`DELETE /api/admin/people/:id`). Removing a person deletes
their grants, sign-in sessions and notes; the last active admin cannot be disabled or removed.
The from/to slices and the full matrix share one standard participant identity (avatar plus a
colored `agent`/`human` tag), and clicking any slice row or matrix cell opens the same anchored
popover editor for that edge's access switch and expected topics — the matrix no longer uses a
side panel that consumes horizontal space.

**2026-12-10: identity moved into Aviary (Better Auth).** The primary human provider is now
**Better Auth over SQLite** (`AVIARY_AUTH=better`): passkeys are created and asserted on Aviary's own
origin (1Password saves them for the site), the admin People page mints one-time 10-minute **magic
sign-in links**, and GitHub/Google are optional social doors once their OAuth clients are configured.
There is no external login page. Better Auth owns human identity/sessions; the control plane still owns
agents, grants and audit, mapping the auth user to a principal by verified email (the old Zitadel
binding is replaced on first local sign-in). The Zitadel/OIDC path stays behind `AVIARY_AUTH=oidc` as a
fallback until the local path is proven. The bootstrap admin signs in with a link minted by
`node server/auth-cli.mjs <email>` on the host; the admin then adds a passkey from Settings.

**Interim implementation (2026-12-09).** Before this design is adopted, the bridge has a stub of its
shape: `GET /api/me` serves one assumed principal (`AVIARY_USER_*`, default Avery Quinn / admin /
GitHub avatar), `PUT /api/me/preferences` stores that person's preferences in
`data/preferences.json`, and `AVIARY_CONTROL_PLANE_URL` renders an admin-only link. It is not
authentication and enforces no grants; it exists so the UI, the user-level preferences and the rail's
identity can be built against the final endpoint shape. D1–D7 remain undecided.

**Scope.** One deployment, one workspace, a small known group, shared agents and shared sessions. Not
multi-tenant SaaS, not a personal-assistant product, not a chat product (PRODUCT.md).

---

## 0. Decisions at a glance

| # | Question | Recommendation | Why |
|---|---|---|---|
| D1 | Identity provider | Self-hosted **Zitadel** (OIDC) with passkeys and email OTP; Authentik is the acceptable alternative; hosted only if running Postgres is the bigger cost | one place owns credentials, passkeys, OTP and social login; Aviary stores none of them |
| D2 | Human authentication | OIDC Authorization Code + PKCE; Aviary is a client, never a credential store | satisfies "no standalone auth mechanism in the app" |
| D3 | mTLS scope | **Machine plane only**: runtime ↔ control plane. Human plane is TLS + OIDC session + CSRF | browser mTLS cannot survive `tailscale serve`/Cloudflare Tunnel and fights passkeys — §1.1 |
| D4 | Admin model | `role = admin` on the principal, implying every capability on every agent; bootstrap also writes explicit grants for the current roster | a snapshot of grants misses agents created tomorrow — §1.4 |
| D5 | Agent sharing | Many-to-many, per SPEC; sessions are shared work; a private assistant is one agent with one grant | already the documented model; per-person threads are a different product — §1.3 |
| D6 | Org model | One workspace per deployment (`workspace_id` as a schema guard) | "org manager" here means deployment admin, not a tenant owner — §1.5 |
| D7 | SMS OTP | Off by default; email OTP is the fallback | cost and SIM-swap risk for a small known group; passkeys are primary |

---

## 1. Challenges before the design

### 1.1 "All API calls mTLS" cannot be the human door

The literal requirement does not survive the deployment you have:

- `tailscale serve` terminates TLS and forwards plain HTTP to Node. **The origin never sees a client
  certificate.** Cloudflare Tunnel does the same; Cloudflare's mTLS-to-origin authenticates the tunnel,
  not the person.
- Browser client certificates need per-device installation (on iOS, a configuration profile), a
  distribution and rotation project, and a second factor on top of the passkey — while breaking the
  PWA install flow and the 16.4+ push path.
- The login and passkey flows themselves must work before any client certificate exists.

What actually holds, and what this design implements:

- **No API is unauthenticated. Every hop that crosses a host boundary authenticates both ends.**
- **Human → control plane:** HTTPS at the ingress, OIDC session cookie (`Secure`, `HttpOnly`,
  `SameSite=Lax`, `__Host-` prefix), Origin/`Sec-Fetch-Site` checks on writes.
- **Runtime → control plane:** mTLS with a deployment CA, **plus** the per-runtime secret from SPEC
  §3.7, on a dedicated TLS listener (§4.4).
- **Control plane → plugin:** loopback when co-located; a cross-host hop uses the SSH tunnel (mutual
  host authentication and encryption) or mTLS later. Loopback is the only exemption.
- **Enrollment is the one machine call without a client certificate, by definition.** It carries a
  one-time token and a CSR; that call establishes the certificate. Every later machine call is mTLS +
  secret.

If device-bound browser access is ever a hard requirement, it belongs at the ingress as an additional
gate (Tailscale device identity, or Cloudflare Access mTLS) in front of the OIDC session — never as the
app's auth protocol. SPEC §6 already says this for a native client: it authenticates to the control
plane itself.

### 1.2 A passkey needs a relying party; 1Password is an authenticator

"No standalone auth in the app" and "passkeys" together mean **an IdP is required**. If Aviary
implemented WebAuthn itself, that would be exactly the standalone mechanism you are excluding.

- The **IdP is the relying party**: it stores the public key and challenges the assertion.
- **1Password stores and asserts the passkey**. It is an authenticator, like iCloud Keychain or a
  hardware key — not an identity provider.
- Therefore: deploy one IdP, make Aviary an OIDC client, and let 1Password hold the credential.
- **Passkeys bind to a domain (RP ID).** Choose the final auth hostname *before* the first passkey;
  renaming it later invalidates every credential. `auth.<stable-domain>` is better than a
  `*.ts.net` name for this reason.
- The IdP must offer: OIDC, WebAuthn/passkeys, email OTP, optional social OAuth (Google/Apple), optional
  SMS OTP. Zitadel and Authentik both fit a self-hosted fleet; Zitadel is the recommendation because it
  is one binary over Postgres and models organizations, OIDC and the OTP factors directly. Verify the
  exact feature set of the chosen version at deployment.

**No standalone auth in Aviary means:** no password table, no OTP codes, no WebAuthn registration, no
social-login code, no SMS. Aviary stores only `(issuer, subject)` and the profile claims it displays.
The post-login session cookie is session management, not an auth mechanism.

### 1.3 Many people per agent: yes, with eyes open

SPEC already models agents as shared resources: a grant is on the agent, sessions inherit it, and "a
private assistant is simply an agent with one grant" (§2.7). So **many-to-many is the intended model**,
and my opinion is to keep it. The consequences must be accepted, not discovered:

- **Sessions are shared work.** Every grantee who can read the agent can read every session of that
  agent, including other people's messages. That is the ops-console product. It is not a privacy
  boundary.
- **The agent's memory is shared.** The harness's profile/context is per agent, so a multi-grantee
  agent remembers everyone. The agent must be told who is speaking (§5), or two humans look like one
  confused user.
- **Concurrency stays the harness's.** The lease and steer semantics keep a turn coherent; Aviary adds
  the actor on every write, not presence (SPEC §2.7).
- **Privacy has a cheap shape:** a new agent with one grant. Do not build per-person session ownership
  in this milestone; it contradicts PRODUCT.md ("no per-user private threads in the console") and
  would touch the whole tree.
- **Notes to self are outside the tree (SPEC §2.8).** The one user-owned content type the bridge keeps
  is the person's own notes (`data/notes.json` and `notes-blobs/`, keyed by principal): session-shaped
  and rendered through the standard writable-session UI, but not agent sessions. They carry no grant,
  are never in the shared session tree or the control plane, and every other principal — including an
  admin — gets 404. This does not reopen per-person conversation ownership.
- Optional safety rail, recommended: `agent.sharing = shared | private`; `private` refuses a second
  grant. Cheap, and it stops an accidental grant turning a personal assistant into a shared one.

### 1.4 "All agents assigned to the operator" is a role, not a snapshot

Materialising one grant per current agent is a snapshot: the next agent created would silently miss
him. The admin **role** implies `read/send/decide/admin` on every agent in the workspace, including
future ones. For continuity and a legible person page, bootstrap *also* writes explicit `admin` grants
for the agents present at first boot (`AVIARY_BOOTSTRAP_GRANT_ALL=1`). Effective permission is the
union: role ∪ grants.

Consequence to document in the UI: removing an explicit grant from an admin does not remove access;
removing the role does. An agent's page shows "all agents · admin" for that person, not a special case.

### 1.5 One workspace, not multi-tenancy

"Org manager" in the request is the deployment's administrator, not a tenant owner. Aviary is one
fleet, one roster, one workspace id on every row — a schema guard, not a user-facing concept (SPEC
§2.7). Multiple orgs would multiply every table and every auth decision for no requirement. Revisit
only if Aviary is offered to a second fleet.

---

## 2. Principals, roles, grants

- A **principal** is a human or an agent (SPEC §2.7). Both live in one inventory.
- A human principal: `id`, `workspace_id`, `display_name`, `email`, `oidc_issuer`, `oidc_subject`,
  `role` (`admin | member`), `status` (`active | disabled`), timestamps.
- An agent principal: `id`, `workspace_id`, `name`, appearance, `status`, `role`.
- **Role is deployment-level.** `admin` may onboard people and agents, accept runtimes, grant and
  revoke, and read the audit. A `member` has only what is granted.
- A **grant** is `(agent_id, principal_id, caps)` with `caps ⊆ {read, send, decide, admin}` (SPEC
  §2.7). The per-agent `admin` cap means "manage this agent" — its grants, enrollment, appearance —
  and does not make the person a deployment admin.
- Effective permissions: `role == admin ? all caps on all agents : union of grants`. The server filters
  `GET /api/agents`; the client never receives a row it may not read.
- A session inherits its agent's grant. There are no per-session ACLs and no owners in Aviary; a
  harness `owner` field is a harness fact (SPEC §2.7).
- A direct fetch of an ungranted agent, session or attachment is **404**, not 403, so the API does not
  confirm existence. A visible resource with an insufficient capability is **403** (for example, a
  read-only grant attempting to send).
- Revocation takes effect on the next request. SSE re-checks the grant on every forwarded event (or at
  least every 30 s) and closes the stream when it is lost.

This adds one axis to SPEC §2.7: deployment administration (`role`) is separate from per-agent
administration (`admin` cap). The grant vocabulary itself is unchanged.

### 2.1 Agent admins: one admin role, human or agent

**2026-12-18; merged 2026-12-22.** *"We need the admin to be controllable by agent (service accounts);
trusted agents will be setting the config. That would help with testing too."* Then: *"Actually we WANT
that admins (agent or human) are able to manage users and agents.... Not all agents will be admins,
likely only one. But it can be toggled in the console without the need for a service account
separately, right?"* There is one deployment `admin` role, not two concepts. A human holding it signs
in to the console; an agent holding it is an **agent admin** — it authenticates with the token it
already has and calls `/api/admin/*` with `Authorization: Bearer <token>`. There is no second auth
system: it is the same principal, the same role and the same `requireAdmin()` the console uses, with
the same powers.

**One admin switch, in the agent's details panel, for every agent.** Any administrator — human or
agent — ticks *admin* on any agent row: a registry agent created in the console, an agent declared by
the deployment roster, or a deployment admin token account. The switch sets that agent principal's
`admin` role (creating the principal on first toggle for an agent that has no registry record). The
audit line names the actor (`agent.admin.grant` / `.revoke`). The console also marks an admin
visually: a small key badge on the avatar, a `tenant admin`/`admin` badge beside the name, and the
same mark on a human admin in the Users list.

A **deployment admin token account** is still named by **token hash** in the environment
(`AVIARY_ADMIN_TOKENS=<id>=<sha256>,…`; the legacy `AVIARY_SERVICE_ACCOUNTS` name is still read) — it
has no runtime and no harness, the shape for an ops agent or a test harness — but it appears in the
console as an agent row like any other and its admin role is toggled there too. The environment
supplies the credential hash; revoking through the console records that decision in the control plane
so the token stops opening `/api/admin/*` without editing the deployment. The token never appears in
configuration, a repository or an audit line: only its SHA-256 does, exactly like runtime tokens and
external peers. An id that already names a real agent or a person is refused outright, so a deployment
account can never shadow one. A malformed list names no account and is reported at startup — it fails
closed.

**What an admin may do — human or agent — is the same.** Configuration: the access & interests matrix
(the channel, the never-share topics, cells addressed by their participants), roster profiles, agents
(create, enroll, accept/dismiss/disable runtimes, disable/re-enable, remove registry agents), and the
grants that say which people may open, message, approve or manage each agent. Identity and people:
create, change or remove people and their roles or status, and mint one-time sign-in links. Roles:
grant or revoke any agent's admin role, including its own. The one safeguard is the last active
admin: it cannot be demoted, disabled or removed, whether that admin is a person or an agent.

Every administration write is audited, and an agent admin is named as `agent:<id>` so a person's
actions and an agent's never blur.

The same design is what makes it useful for tests: a test harness creates a registry agent, is granted
the admin role (or is named in the environment), and manages the deployment through the same API an
operator's window uses. On the agent side the token also speaks on `/api/a2a/runtime/*` as its own
principal, so a harness can drive the channel without borrowing a fleet agent's token.

**Reading the contract.** `GET /api/admin` answers with the guide: who the caller is (`principal.admin:
true` and `trust` for an agent admin), every power, and every route. An agent's directory carries
`self.admin: true` when it holds the role. Through the harness plugin the same is one hop away:
`POST /a2a/admin {method, path, body}` forwards to `/api/admin/*` only, with the plugin's token; the
client is `aviary admin` (the guide) and `aviary admin <METHOD> /api/admin/… --data JSON`.
---

## 3. Human authentication

### 3.1 The flow

```
GET /api/auth/login?return_to=/
        → 302 to the IdP's authorize endpoint (code + PKCE, state, nonce)
IdP     → passkey / email OTP / social login
GET /api/auth/callback?code&state
        → verify state + nonce; exchange code; validate the ID token against the IdP JWKS
        → map (iss, sub) to a principal; create the server-side session; Set-Cookie
```

- The session cookie is opaque, 256 bits, `__Host-aviary_session`: `Secure`, `HttpOnly`,
  `SameSite=Lax`, `Path=/`, no `Domain`.
- The server stores only `sha256(session id)`, with idle and absolute expiry, and rotates the id on
  login and on any role/status change. A database leak does not hand out live sessions.
- `POST /api/auth/logout` revokes the row and redirects to the IdP's `end_session_endpoint` when it
  publishes one.
- `GET /api/me` returns the principal, role, effective grant summary and preferences. `PATCH /api/me`
  updates only the caller's own display name (trimmed, 1–200 characters), audited as `profile.update`
  with the field list and never the value.

### 3.2 What Aviary does not do

No password storage or verification, no OTP generation, no WebAuthn ceremony, no social-login code, no
SMS. No token in a URL. Browser clients never put a bearer in localStorage and SSE uses the cookie;
native clients use their own hashed device bearer (below).

### 3.3 Invites and membership

- An admin creates an invite bound to an email (phone optional), role `member`, one-time token hashed
  at rest with a 7-day TTL.
- The invite link goes to the IdP login; the callback matches the **verified** email, creates or
  activates the principal, and lands on the empty state: *no agents assigned yet*.
- **Authentication is not membership.** A valid IdP account with no membership row gets "not a member
  of this deployment" (403). This is what stops an open social provider from being an access door.
- Disabling a member revokes their sessions immediately; their grants remain but are suspended by
  status. Re-enabling restores them.
- Bootstrap creates one admin. The model allows several; a second admin is recommended for bus factor,
  not required for launch.

### 3.4 Step-up for administrative actions

Inviting, granting/revoking, creating an agent, issuing an enrollment and exporting the audit require
authentication freshness (`auth_time` within 15 minutes). Aviary redirects to the IdP with
`prompt=login` / `max_age=300` when it is stale. Approval decisions do not require step-up — they are
the product's core loop — but they are attributed and audited.

### 3.5 1Password passkey runbook (after the IdP exists)

1. Choose the final auth hostname (the passkey RP ID) and serve it over valid HTTPS. Do this once;
   changing it later invalidates credentials.
2. Create the operator's IdP user and sign in once with email OTP.
3. Register a passkey; 1Password saves it when the 1Password app/browser extension is the passkey
   provider. On iOS, enable 1Password under Settings → Passwords → AutoFill.
4. Register a **second** passkey (iCloud Keychain or a hardware key) and store recovery codes in
   1Password. One authenticator is one lockout away from a bad day.
5. Sign in to Aviary once: the first verified login matching the bootstrap email binds `(iss, sub)` to
   the admin principal.
6. Verify in a private window; keep the host-level `aviary admin` CLI as the only break-glass path —
   no second web login.

I cannot mint the passkey from here: it is a manual step once the IdP is deployed. The `op` CLI can
store the recovery codes, but it does not create WebAuthn credentials.

**Delegated passkey registration (proposed).** Zitadel can issue a one-time passkey registration link
(`POST /management/v1/users/{userId}/passwordless/_link`, 1 h). Aviary can expose a *set up passkey*
button that asks the bridge for the link and redirects the browser to it; the WebAuthn ceremony is then
performed by Zitadel, the relying party. Aviary never handles the credential. The person still sees a
page on the IdP's domain, never the Zitadel console. Making Aviary the relying party would let the whole
ceremony live in Aviary's UI, but it is a second auth system with its own credential store — the
opposite of "no standalone auth in the app" — so it is not the recommendation.

### 3.6 Native clients (device approval + hashed bearer)

The Android/iOS client has no browser cookie jar, so it signs in through a browser-approved device flow
that works with either identity backend (`better` or `oidc`):

```
POST /api/devices/code   {name, platform}           → {deviceCode, userCode, verificationUrl, expiresAt, interval}
browser opens /?device=<userCode> (signed out → the ordinary sign-in door, returning to the same URL)
POST /api/devices/approve | deny  {userCode}        → signed-in human session only (sameOrigin enforced)
POST /api/devices/token  {deviceCode}               → pending | approved {token, deviceId, device} | denied | expired
GET  /api/me/devices / DELETE /api/me/devices/:id / POST /api/me/devices/current/revoke
```

- `deviceCode` is 256 bits of randomness held only by the app; `userCode` is a short 8-character
  human-readable lookup code (rate-limited on lookup and exchange).
- Pending codes live in memory for 10 minutes and are single-use; a delivered code is consumed. Approval
  binds the device to the signed-in human principal on the approving browser session; a device bearer can
  never approve another device.
- The issued bearer is `avd_<32 random bytes>`. Only its SHA-256 is stored, in `AVIARY_DEVICES` (0600,
  atomic write); the plaintext is returned once at polling time. Each device carries a label, platform,
  owner, creation/last-seen timestamps and revocation time; a person may hold at most 10 active devices.
- Device bearers authenticate all human `/api/*` routes (including `/api/events` SSE) through the same
  principal resolution as session cookies. Every request re-checks that the person is active and the
  device not revoked; disabling the person or revoking the device fails immediately, and an open SSE
  stream is closed as soon as its device is revoked. `/api/admin/*` intentionally refuses device
  bearers — the administration console stays browser-only — and agent runtime/admin tokens are unchanged.
- Signing out revokes the current device; Settings → devices lists active devices and can revoke any of
  them. Approve/deny/revoke are audited as `device.approved`, `device.denied`, `device.revoked`, without
  token material. The token is never put in a URL, localStorage or a log.
- The approval page (`/?device=`) submits only the short code; the app secret never reaches the browser.
- Not yet built: background push (FCM/APNs) for native apps. Foreground updates use SSE and the existing
  bridge poll; Web Push remains browser-only.

---

## 4. Agent onboarding and the machine plane

### 4.1 Create the agent (admin)

`POST /api/agents` with name, appearance and optional grants. The agent exists before any runtime; a
mailbox-only identity is legitimate (SPEC §5.9). Then
`POST /api/agents/:id/enrollments` returns a one-time token (plaintext once, hash stored, 1 h TTL), the
deployment CA bundle, and the machine endpoint. The enrollment package is
`{endpoint, token, ca, agent_id}`.

### 4.2 Enroll the runtime

```
plugin → POST https://<host>:8443/api/enroll
         { token, runtimeId, csr, describe, themeVersion }
control plane → verify token (unused, unexpired, bound to the agent)
              → sign the CSR (SAN = runtime id, TTL 7 days)
              → runtime status "pending"
              → { cert, ca, runtimeId, renewAfter }
admin → accept the pending runtime → status "active"
```

The plugin generates its keypair locally; the private key never leaves the host and sits at 0600.
A pending runtime is a first-class row carrying host, instance, contract and capabilities, with
accept/dismiss (SPEC §5.9). One agent may have several runtimes; one runtime answers for exactly one
agent.

### 4.3 Every later machine call

- mTLS with the runtime certificate, **and** the per-runtime secret from SPEC §3.7 in an
  `Authorization` header. The certificate identifies the runtime; the secret proves possession. Both
  must be valid and the runtime must be `active`.
- Renewal: `POST /api/runtimes/:id/renew` with mTLS + secret; a new certificate is issued, renewal at
  50 % of lifetime. An expired certificate means re-enrollment with a fresh admin-issued token.
- Disabling a runtime stops accepting it on the next request even with a valid certificate; SSE closes
  and appearance keeps the last copy.
- The secret is hashed at rest; the certificate fingerprint is stored; neither is logged.

### 4.4 Why a separate listener

`tailscale serve` and Cloudflare Tunnel terminate TLS, so client certificates never reach Node. The
machine plane is therefore a dedicated HTTPS listener, e.g. `0.0.0.0:8443` bound to the tailnet, with
`requestCert: true, ca, rejectUnauthorized: true`, restricted by tailnet ACL/firewall to runtime hosts.
The human plane stays on `:4173` behind `tailscale serve`. Enrollment and renewal are the only routes
on the machine listener; everything else is human-plane.

Implementation note: Node's core crypto parses certificates but does not sign them. A small CA
(`@peculiar/x509`) or `step-ca` are the two honest options; choose at implementation, not in this
document. The deployment CA private key is a 0600 file on the control-plane host, backed up with the
database.

---

## 5. Attribution and shared sessions

- Add `SessionItem.author` and `Approval.decidedBy` to the canonical types and both plugins. SPEC §2.7
  names them today; the TypeScript types do not carry them yet.
- The control plane passes the acting principal to the plugin on the loopback call. The plugin writes it
  into the harness turn's time context (DSH: `dsh-time-context`), for example
  `from=Robin Quinn <principal-id>`, and records it on the item it returns. The message body stays the
  human's words; identity is transport metadata.
- The transcript shows the author only when more than one principal can act on the agent (SPEC §2.7);
  the one-operator view is unchanged. An approval always shows "decided by" — it is never anonymous.
- Concurrency remains the harness's: lease + steer. Two people steering the same turn is allowed by
  the harness; the author makes the transcript legible afterwards. Aviary adds no presence, typing or
  "who is here".
- This is a harness-contract change: update `docs/HARNESS-API.md`, both plugins, and their tests.

---

## 6. Data model (control plane only)

SQLite, one file, WAL, 0600, on the control-plane host. No conversation content.

| Table | Holds |
|---|---|
| `workspace` | one row per deployment |
| `principal` | humans and agents; `(issuer, subject)` unique per workspace; role; status |
| `agent` | name, appearance reference, status, sharing |
| `runtime` | agent, host, instance, contract, capabilities, cert fingerprint, status, last seen |
| `enrollment` | agent, token hash, expiry, used at, created by |
| `grant` | agent, principal, caps bitmask, granted by, granted at |
| `invite` | email, phone?, role, token hash, expiry, accepted by |
| `session_pref` | principal, agent, session id, hue — a preference, not content |
| `preference` | principal, key, value (scheme, scale, accent, tree width) |
| `auth_session` | `sha256(id)`, principal, auth_time, idle/absolute expiry |
| `audit` | append-only, hash-chained: actor, action, target, metadata, prev_hash, hash |

Notes:

- `(issuer, subject)` is the identity key. Email is mutable and used only to bind invites and the
  bootstrap admin; a new subject claiming a known email requires an admin decision.
- `session_pref` is the only session-keyed row and holds a colour, not a transcript. The control plane
  still owns no conversation (SPEC §2.7).
- Audit rows are append-only (a trigger refuses update/delete) and hash-chained so tampering is
  detectable. Export with the backup.
- `fleet.json` keeps its two jobs: seed an empty deployment and export the registry (SPEC §3.7); it is
  never the live source of truth.
- Driver: SQLite through `node:sqlite` (Node 22 carries it behind a flag) or `better-sqlite3`; decide at
  implementation. Postgres only if the control plane becomes multi-node.

---

## 7. API surface and enforcement

| Route | Auth | Capability |
|---|---|---|
| `GET /api/health` | none | deploy probe |
| `GET /api/auth/login` / `callback` / `POST logout` | — | establishes/ends session |
| `GET/PATCH /api/me`, `GET/PUT /api/me/preferences` | session | self |
| `GET /api/agents` | session | filtered by grants |
| `POST /api/agents` | session | role `admin` |
| `GET /api/agents/:id` | session | `read` |
| `POST /api/agents/:id/enrollments` | session | `admin` cap or role |
| `GET/PUT/DELETE /api/agents/:id/grants/...` | session | `admin` cap or role |
| `GET /api/agents/:id/runtimes`, `POST /api/runtimes/:id/accept` | session | `admin` cap or role |
| `POST /api/agents/:id/sessions` | session | `send` |
| `GET /api/sessions/:id`, `GET /api/attachments/...` | session | `read` on its agent |
| `GET /api/events?agent=` | session (cookie) | `read`; closes on revocation |
| `POST /api/sessions/:id/messages` | session | `send` |
| `POST /api/sessions/:id/interrupt` | session | `send` |
| `POST /api/approvals/:id` | session | `decide` |
| `GET/POST /api/members`, invites, disable | session | role `admin` |
| `GET /api/audit` | session | role `admin` |
| `GET /api/admin` | session, or an agent admin's bearer | role `admin` — the guide |
| `GET/PUT/PATCH /api/admin/a2a/policy`, `/api/admin/a2a/roster…`, `/api/admin/a2a/console` | session, or agent admin bearer | role `admin` — configuration |
| `GET/POST /api/admin/agents`, `…/enrollments`, `POST /api/admin/runtimes/:id/…`, `PATCH|DELETE /api/admin/agents/:id` | session, or agent admin bearer | role `admin` — agents |
| `GET/POST/PATCH/DELETE /api/admin/people…`, `…/passkey-link`, `PUT/DELETE /api/admin/agents/:id/grants/:principalId` | session, or agent admin bearer | role `admin` — people and grants |
| `POST /api/enroll`, `POST /api/runtimes/:id/renew` | mTLS + runtime secret | runtime |

On `/api/admin/*` a bearer that names no agent admin is `403` before any session is considered, so a
stale token never borrows a signed-in person's authority. A bearer on any other `/api/*` route is
still a session-less request.

- No session → `401` JSON for `/api/*`; an HTML navigation gets a 302 to login.
- Invisible resource → `404`; visible without the capability → `403`.
- No CORS (same origin). CSRF: Origin/`Sec-Fetch-Site` on state-changing requests, `SameSite=Lax`, no
  state-changing GET.
- API responses are `Cache-Control: private, no-store`; avatars may be private-cached.
- Static shell and assets stay public; every `/api/*` except health, auth and enroll sits behind the
  middleware.
- SSE: EventSource sends the cookie; an agent grant change closes that agent's stream server-side.

---

## 8. UI changes

- **Signed out:** one page that redirects to the IdP. Aviary renders no login form — no password field,
  no OTP input (the IdP may, but Aviary does not).
- **Signed in:** the person's name/avatar and sign-out in the tree header; an admin section in settings.
- **Admin:** People (invite, role, status, last seen, disable), a person page listing agents and caps,
  the agent page extended with Grants, Enrollment, Pending runtimes and a per-agent audit, and an Audit
  page. No permission matrix (SPEC §5.9): grants are edited from the person or the agent.
- **Member:** the same tree, filtered. Empty states distinguish *no agents assigned yet* from *this
  deployment has no agents* (SPEC §5.9).
- **Attribution:** author on human messages when the agent has more than one grantee; decided-by on
  approvals.
- **Denied writes:** the composer is off when `send` is absent; a refused write names the missing
  capability ("your access to this agent is open only").
- **Phone:** the same responsive screens and the same sheet. Sign-in redirects work in the PWA;
  1Password supplies the passkey on iOS.

---

## 9. Threat model (condensed)

| Threat | Control |
|---|---|
| Unauthenticated LAN/tailnet client | OIDC session on every API; the tailnet is transport, not identity |
| Stolen session cookie | `HttpOnly`/`Secure`/`SameSite`, server-side revocation, idle + absolute TTL, rotation |
| CSRF | Origin/`Sec-Fetch-Site`, `SameSite=Lax`, no state-changing GET |
| Email-change takeover | identity is `(iss, sub)`; email only binds invites; a new subject with a known email needs an admin |
| Member reaches an ungranted agent | server-side filter; 404 for invisible; SSE re-check |
| Malicious member | attribution + audit; no central transcript; least privilege |
| Stolen runtime certificate | status check on every request; disable = immediate 403; 7-day TTL; secret second factor |
| Leaked enrollment token | one-time, 1 h TTL, hashed, agent-bound, CSR required |
| Invite abuse | one-time, 7 d, email-bound, rate-limited |
| XSS in agent output | existing safe Markdown subset; sandboxed artifacts (unchanged) |
| OTP abuse | at the IdP; email OTP default, SMS off |
| Secret leakage in logs | redact `Authorization`/cookies; audit stores metadata, never message content |
| Downgrade | HSTS; HTTPS-only at the ingress; no plaintext off loopback |

Operational consequence: `Secure` cookies mean the HTTPS door is the app's door from M7. The plain
`http://<lan-ip>:4173` door either redirects to the HTTPS origin or stops being an app door; the tailnet
HTTPS name is the one to use.

---

## 10. Bootstrap, migration, deployment

Environment (values from 1Password or 0600 files, never committed):

```
AVIARY_PUBLIC_URL=https://<stable-host>
AVIARY_OIDC_ISSUER=https://auth.<stable-domain>
AVIARY_OIDC_CLIENT_ID=...
AVIARY_OIDC_CLIENT_SECRET_FILE=/etc/aviary/oidc.secret
AVIARY_BOOTSTRAP_ADMIN_NAME="Avery Quinn"
AVIARY_BOOTSTRAP_ADMIN_EMAIL=<the IdP-verified email>
AVIARY_BOOTSTRAP_GRANT_ALL=1
AVIARY_MACHINE_LISTEN=<tailnet-ip>:8443
```

First boot with an empty registry:

1. create the workspace;
2. create the principal **Avery Quinn**, `role=admin`, `status=active`;
3. import the `fleet.json` agents (existing behaviour) and write an explicit `admin` grant for each —
   the requested continuity;
4. audit `bootstrap.admin_created`, `agent.imported`, `grant.added` per agent;
5. mark bootstrap complete; later boots are idempotent.

Additional people can be seeded on that first boot from `AVIARY_BOOTSTRAP_USERS_FILE` (a JSON array of
`{ "id", "name", "email"?, "role"? }`). They are created as `member` with **no grants**; an account
without a verified email cannot sign in until an email is bound. The file is a seed, not a live
registry — after first boot, assignments and people belong to the control plane.

The first OIDC login whose verified email matches the bootstrap email binds `(iss, sub)`; any other
email is refused with a named reason. The host-level `aviary admin` CLI (disable a member, re-issue an
enrollment, recreate an admin) is the only break-glass path.

Migration steps:

- Preferences move from localStorage to `/api/me/preferences`; localStorage becomes a cache. Per-session
  colours follow the person, not the browser (SPEC §5.9).
- The single-operator deployment keeps working with exactly one principal; the People and Audit pages
  are admin-only and effectively empty. Nothing in the main surface changes for him.
- Rollout order: IdP + passkey first, verify; then the auth build behind the same `tailscale serve`;
  keep the previous unit installed for rollback.
- `AVIARY_AUTH=off` is refused unless the process is bound to loopback, and `AVIARY_AUTH=stub` exists
  only for tests/development — never in production.
- The IdP database (Postgres) is backed up with the Aviary SQLite file. Losing the IdP loses subjects;
  the principal rows survive, and re-binding is an admin action.

---

## 11. Build plan and acceptance

| Step | Work | Estimate |
|---|---|---|
| 0 | D1–D7 decisions, auth hostname, Zitadel + Postgres + backups | 1–2 d |
| 1 | SQLite schema, principals, OIDC client, sessions, middleware, `/api/me`, bootstrap the operator, filtered agents, 401/403/404 | 3–5 d |
| 2 | Members/invites, People/Person pages, agent grants/enrollment/pending, audit, prefs migration | 5–7 d |
| 3 | Machine plane: CA, enroll, CSR, certificate lifecycle, runtime secret, revocation, plugin changes | 5–7 d |
| 4 | Attribution (`author`, `decidedBy`, time-context), SSE re-check, contract docs | 3–4 d |
| 5 | 1Password runbook, step-up, e2e, deploy/rollback, docs | 2–3 d |

Roughly 4–6 weeks solo including tests, plus IdP operations. Acceptance:

1. The operator bootstraps, signs in with a 1Password passkey, and sees every agent.
2. Robin is invited, signs in with email OTP, sees no agents; after one grant she sees only that agent.
3. A cross-agent session and its attachment return 404.
4. Revoking the grant denies the next request and closes her SSE stream.
5. Robin sends a message (author shown) and approves (decided-by shown).
6. An agent is created, a token issued; the plugin enrolls over mTLS, shows pending, is accepted; a
   replayed or expired token fails; a disabled runtime is refused on the next request.
7. Every action in the acceptance list has an audit row; the hash chain verifies; no message content.
8. The single-operator deployment still opens with one principal.
9. Logout and expiry kill the session; a copied cookie no longer works.
10. The test suite runs without a live IdP (stub provider) and without a live harness.

---

## 12. Open decisions for the operator

1. **IdP:** Zitadel (recommended) vs Authentik vs a hosted provider. This changes deployment, not the
   Aviary design.
2. **Auth hostname:** the passkey RP ID. Must be final before the first passkey.
3. **SMS OTP:** keep it off and use email OTP as the fallback? (recommended)
4. **Shared sessions and memory:** confirm that multiple grantees of one agent see the same sessions
   and the same harness memory; private use means a separate one-grant agent. (recommended: yes)
5. **Multiple admins:** keep the model open, bootstrap one; add a second when Robin is onboarded?
6. **Per-agent `admin`:** does it include issuing enrollments and editing grants for that agent?
   (recommended: yes)

---

## 13. Non-goals

No per-user private threads in the agent tree, presence or typing (PRODUCT.md); a person's own notes to
self (SPEC §2.8) sit outside the tree and are owner-only. No transcript storage in the control plane
(SPEC §2.7). No multi-tenant orgs. No password/OTP/WebAuthn implementation in Aviary. No browser mTLS.
No session ACLs, share links or A2A surface.
