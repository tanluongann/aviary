# Codebase audit status

This is an active audit, not a sign-off. It covers fixes for status, persistence, agent isolation,
artifact opening, and browser-side reconnect behavior. The full repository audit remains open.

## Addressed in this checkpoint

- Status derivation now rejects malformed timestamps and handles future timestamps consistently;
  `StatusBadge` no longer drives periodic render updates of its own.
- Session-scoped browser state uses the agent/runtime/session identity rather than a session ID
  alone. This covers transcript details, content tabs, optimistic sends, focus/stop state, pagination,
  unread probes, themes, and cached artifacts. Legacy unscoped content/transcript data is restored
  only when its owner is known from the fleet or the selected route.
- The panel remembers Home separately for each chat without closing its documents. A stale
  transcript cache no longer discards a saved tab before the fresh transcript can restore it.
- Live session projections and close/progress updates are constrained to the owning agent/runtime
  where that information is available.
- The DSH plugin filters profile session events and checks session ownership before serving
  artifacts. Recent turn events cover the live status while it catches up; after five seconds, the
  live status or a newer persisted observation can correct a missed event. A turn is not marked
  idle merely because its start is old.
- The rail and chat choose status and task progress from the same observation. Optimistic
  messages are no longer treated as evidence that the harness has started thinking.
- Artifact prefetch supplies HTML without replacing the live artifact list. An empty or failed
  prefetch retries once; after a failed document read, the reader can retry from the open tab.
- Metadata-only HTML from Aerie can open through the bridge. File-backed artifacts in both
  plugins report changes without renaming the file, so an open tab can fetch the edited version.
- Panel and stream refreshes no longer discard a slow read when another refresh is requested.
  The browser's `online` event asks for a fleet and transcript refresh; an event stream reopening
  after an error refreshes the selected runtime's full session list and transcript.
- Older list and transcript requests cannot overwrite newer accepted responses for the same runtime
  or chat. A streamed progress or close update also blocks an already-running poll from undoing
  the update. Background transcript reads update counts without clearing the unread dot.
- Build-tool dependencies were upgraded; the dependency audit previously reported no vulnerabilities.

## Verification

The composite-key changes pass the focused app/content/transcript tests (110 tests) and production
build. The Aerie plugin suite ran 37 tests (35 passed, 2 skipped), and `npm audit --omit=dev` reported
no vulnerabilities. Regression tests also cover artifact publication after prefetch, retrying a failed
document read, a slow transcript during browser reconnect, out-of-order responses, and unread
activity without a new message. The status tests cover missed and out-of-order turn events, stale
detail progress, and legitimate long turns. The reconnect test exercises a stream disconnect and
reopen without a browser `online` event.

## Follow-up pass — 2026-12-15

- Transcript paging has parity across both plugins: 20-message pages return `hasMore` and an opaque
  cursor, the bridge forwards DSH's numeric `before` and Aerie's item-id `before` without interpreting
  it, and older pages load without duplicating the newest page. Aerie also orders items
  deterministically (`created_at`, `rowid`).
- One fleet-wide `/api/events` stream replaces per-agent EventSources. The bridge relays events from
  every readable runtime, tags each payload with its agent, and invalidates snapshot caches; the app
  updates only the matching agent/runtime and ignores events for a session that is no longer selected.
- User messages carry an optional sender identity (human/agent/system, name, avatar) from the bridge
  through both plugins to the transcript. A message from another human renders on the left with
  their name and avatar while the reader's own lines keep the right side; untagged transcripts keep
  the previous one-to-one defaults.
- JSON and static bridge responses carry `X-Frame-Options: DENY` and a frame-ancestors CSP. The
  non-GET `/api/*` origin check now applies in every auth mode and accepts the request's own host as
  a same-origin fallback for local/LAN access.
- DSH turn ordering treats only positive sequence numbers as authoritative and falls back to the
  clamped timestamp when absent.

Verification: 799 JS tests and 41 Aerie Python tests pass; typecheck and production build pass.
Live checks against the deployed bridge confirmed seven reachable agents, a fleet SSE stream opening
with `text/event-stream`, Aerie paging (20 + 20 items, no overlap, both with `hasMore`), Aerie sender
metadata, DSH detail with artifact revisions, cross-origin POST 403, and same-origin/localhost POST
passing the origin gate.

## Still to investigate

- Verify artifact opening and edits on the deployed bridge with both plugins updated.
- Investigate network instability across network types, locations, and devices. A 2026-12-15 pass
  observed intermittent connection resets/timeouts from the Mac's path to public HTTPS and SSH
  while the same hosts were healthy from `agent-host` (0.2–1.3 s requests) and the droplet's
  loopback health check stayed under 1 ms; local routing shows multiple tunnel/bridge interfaces
  (`utun4`, `bridge100/101`), so the next check is the Mac's VPN/tunnel path rather than the bridge.
- Verify session isolation, persistence, unread activity, and status on multiple real agents and
  devices, including colliding session IDs and the effect of bridge snapshot caching on live updates.
- Check the reported `harness-plugin/lib/index.js.bak-progress-20261214` cleanup item; that filename
  was not present in the checkout when searched.
- Willow is still running the pre-fleet-events plugin until her active turns finish and she can be
  restarted; the data volume still needs automated snapshots (droplet backups are enabled by
  Terraform defaults, volume snapshots are not automated).
- Caddy was upgraded on the droplet to 2.11.9 (checksum-verified release binary with a 2.6.2 backup at
  `/usr/bin/caddy.bak-2.6.2`); the bridge host's checkout was reconciled to `origin/master` and old plugin
  `.bak-*` files were removed.
