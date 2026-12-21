# Delivery architecture

This document tracks the delivery-layer rebuild: events, chat sync, attachments, documents and
artifacts move off one Node process on one regional origin toward four separated planes.

```
browser / desktop / phone
  ├─ app shell + hashed assets ──▶ CloudFront ──▶ S3 app bucket
  ├─ REST API + resumable events ─▶ CloudFront ─▶ origin (ALB -> EC2 bridge :4173)
  ├─ signed attachments/docs ─────▶ CloudFront (files hostname) ──▶ S3 files bucket
  └─ uploads ─────────────────────▶ presigned PUT ─▶ S3 uploads/ (quarantine) ─▶ objects/
agent plugins ── outbound WSS /api/runtimes/channel ──▶ bridge event log / read model
```

## Implemented in this checkpoint

### 1. Durable event log and resumable stream

`server/event-log.mjs` is a SQLite-backed append-only log (`AVIARY_EVENTS_DB`, default
`data/events.db`). Every event from every runtime channel is appended before it is fanned out, with a
monotonic `seq`, stable `id`, type, agent, optional session and timestamp.

`GET /api/events` is now a cursor over that log:

- fresh connections start at the current tail and receive `aviary/sync` with the current `seq`;
- reconnects send `Last-Event-ID` (EventSource) or `?since=<seq>` and receive missed events only;
- a cursor older than the retained window or ahead of the log receives `aviary/reset` and the client
  refreshes its snapshots;
- only events for agents the principal may read are replayed or streamed;
- every frame carries its data plus `agent`, `seq` and `id`, so the stream is data-bearing, not just a
  refetch hint;
- SSE frames use `id: <seq>`, 15 s heartbeats, no-store, and Caddy/CloudFront compression disabled.

The browser remembers the last applied seq per user (`aviary.user.<id>.stream`), passes it as
`?since=` on a new EventSource, updates it from every received event, and takes the server's tail on
`aviary/reset`.

### 2. Direct object delivery

`server/object-store.mjs` implements two backends behind one interface:

- `local` (development/tests): files under `AVIARY_OBJECTS_DIR`, HMAC-signed local download URLs;
- `s3` (production): presigned PUT tickets, HeadObject verification, server-side copy from
  `uploads/<id>` to immutable `objects/<agent>/<session>/<id>.<ext>`, and CloudFront signed download
  URLs (RSA/SHA-1 policy signature using the key pair from Terraform/SSM). If the CloudFront key is
  absent it falls back to a presigned S3 GET.

Bridge routes:

| Route | Purpose |
|---|---|
| `POST /api/uploads` | authorize `send` on the agent, create a pending ticket, return a short-lived upload URL + required headers |
| `PUT /api/uploads/:id/content` | local backend only: accept bytes for the pending ticket |
| `POST /api/uploads/:id/complete` | verify size/owner, promote quarantine -> immutable object, emit `aviary/file` |
| `GET /api/files/:id` | authorize `read` on the agent, return a 302 to a freshly signed URL (or JSON with `?json=1`) |
| `GET /api/files/:id/content` | local backend only: validate the signed HMAC + expiry and serve bytes (with Range) |

The browser connector has `uploadFile()` (ticket -> PUT -> complete) and sends only object references
(`files: [{ id, name, mime }]`) with a message. The bridge resolves each reference into a short-lived
signed URL for the plugin, and the DSH plugin now fetches that URL directly (with a 15 s timeout and
the existing total-size cap) instead of receiving base64 bytes through the bridge. Legacy inline
base64 files still work for older callers.

### 3. Terraform full-AWS delivery + origin stack

`infra/terraform/aws-*.tf` provisions S3 app/files buckets (private, versioned, SSE, CORS, lifecycle
quarantine cleanup), CloudFront OAC + two distributions, ACM certificates (CloudFront in `us-east-1`,
ALB regional), Route 53 origin/staging/files records, CloudFront policies, a signed-URL key group
(private key in SSM), a dedicated VPC with public subnets, an internet-facing ALB with TLS and health
checks, an EC2 bridge VM (`t4g.small`) with an encrypted EBS data volume and instance role, and
optional production cutover records behind `cutover = true`. `cutover` defaults to `false`; applying
the default stack never changes the production DNS record.

CloudFront's origin is the ALB; Caddy is removed from the new origin. The origin VM is administered
through SSM Session Manager (no public SSH/HTTP). The old DigitalOcean droplet remains as the
rollback path until the cutover is verified.

## Live cutover (2026-12-15)

The full-AWS stack is live: CloudFront fronts S3 app assets and signed private files, and proxies the
API/SSE/WSS to `origin.aviary.example.com` -> ALB -> EC2 (`t4g.small`, encrypted EBS data volume,
SSM admin). Production DNS `aviary.example.com` is a Route 53 alias to CloudFront. The DigitalOcean
bridge was stopped and disabled as the rollback path; its data volume snapshot was migrated into the
EC2 EBS volume. The migration objects under `uploads/migration/` were deleted after the copy.

Verified live after cutover: seven runtimes reconnected through CloudFront WSS -> ALB -> EC2 without
agent changes; `/api/me`, `/api/agents` (7 reachable), Coral's session list, and `/api/events`
(`aviary/sync`) work through the public domain; CloudFront serves `index-Clbm5KGp.js`; the signed
object flow (ticket -> S3 PUT -> complete -> CloudFront signed URL) was verified on the staging
distribution before the swap.

## Still to build before the architecture is complete

1. **Materialized session summaries + canonical delta events.** The log currently stores the events
   the plugins already emit (`aviary/say`, `aviary/progress`, `aviary/closed`, host events). Host
   events still trigger a list/detail refetch in the client; the bridge needs a materialized read
   model (session rows, status, unread hints) updated from events, and plugins should push canonical
   row/item deltas and a backfill/outbox/ack protocol so reads no longer wait on the runtime channel.
2. **Artifact/document object migration.** Existing artifacts are still served through the plugin
   artifact routes; artifact HTML and document revisions should be promoted into the files bucket
   and referenced by object key/revision from events.
3. **Realtime transport validation through CloudFront.** Test authenticated SSE through the staging
   distribution; if CloudFront buffers streams, switch the browser stream to WebSocket (CloudFront
   supports WSS) or terminate SSE on a dedicated path/origin. The event log/cursor contract is
   transport-agnostic.
4. **Plugin push outbox/backfill** and cold-history reads from the bridge read model, so a slow
   plugin network no longer blocks ordinary readers.
5. **Cutover rehearsal** on `next.<domain>`: upload `dist/` to S3, invalidate CloudFront, exercise
   auth/passkeys/uploads/SSE/WS, then apply `cutover=true`.
