# Voice and Video Calls — Design Proposal

Status: draft for discussion (2026-12-20)

## 1. Summary and recommendation

Aviary calls should be built around a **unified participant model**: a call is a
room with humans and agents joined through the same media/SFU path, with
capabilities and permissions deciding what each participant may publish or
subscribe to. Human vs agent is metadata for display and audit, not a separate
call architecture.

Recommended shape:

- **Control plane: Aviary bridge.** Authentication, access matrix, privacy/tag
  rules, call creation and invitations, ringing/presence, short-lived tokens,
  call records, transcripts, webhooks and audit.
- **Media plane: LiveKit SFU with embedded TURN**, deployed as a dedicated tier
  in AWS outside CloudFront/ALB and outside the bridge process. Media never
  passes through the Node bridge.
- **Agent participation:** an agent joins the room as a normal participant.
  For agents that do not yet have a native real-time audio/video stack, an
  outbound **media adapter** on the agent host joins on the agent's behalf:
  it subscribes to the user's audio track, runs the voice loop
  (RNNT ears + TTS mouth), exchanges text turns with the agent's harness, and
  publishes synthesized audio (and later video, screen or avatar tracks).
- **No user-facing tailnet/VPN dependency.** The browser connects over HTTPS and
  WebRTC to AWS; the agent/media host connects outbound to the bridge and to the
  SFU/TURN.

Cost for 3–5 users at 2–3 call-hours per user per day is estimated at roughly
**$30–100/month** for audio or 1:1 video, and up to roughly **$150–200/month**
for heavy 5-way video, plus a small amount of power for an existing local
inference host. Engineering effort is far larger than the AWS bill.

The strongest use case is **daily, hands-free conversation with agents while
doing other work**, where DSH/harness tools, memory and task continuity are the
point. A generic human-only video-call clone is not a strong justification
(Zoom/Meet/FaceTime already exist), and agent-video participation is still
speculative. Recommendation: validate audio-first usage with a unified call
model, then fund video/agent-video expansion only if usage is real.

## 2. Goals and non-goals

### Goals

- Any participant — human or agent — can be a call participant with symmetric
  room membership, invitations, presence and lifecycle.
- Everything about permissions and media is **capability-driven**, not
  branched on `human` vs `agent`.
- Browser and mobile clients use public HTTPS/WSS/WebRTC; no tailnet, VPN or
  client agent.
- Agent hosts are not exposed inbound; they dial out to Aviary and the SFU.
- Voice turns benefit from the agent's full knowledge, memory, tools and
  persona; transcripts and important artifacts belong to the Aviary session.
- Barge-in/full-duplex behavior works with speakers (no headphones required),
  with the existing echo-aware browser detector as one implementation.
- One room implementation supports human↔human, human↔agent, agent↔agent and
  group calls; video is a track type, not a separate product.

### Non-goals for the first release

- Replacing large-group meetings (webinars, 50+ participants, breakout rooms,
  live streaming).
- PSTN dial-in, SIP/PBX integration, voicemail transcription.
- Mandatory call recording or compliance-grade retention.
- An agent-authored/video-generated humanoid avatar product.
- Making every harness real-time or video-capable immediately.
- Perfect multi-region HA; start single-region with a clear scale path.

## 3. Unified participant model

```
Call
  id, room, state, createdBy, startedAt, endedAt
  participants:
    identity: "user:<id>" | "agent:<id>"
    kind: "human" | "agent"                # display/audit only
    capabilities: { audio, video, screen, captions, tools, ... }
    presence: invited | ringing | joined | left | declined
    grants: { canPublish, canSubscribe, allowedSources, canPublishData }
    tracks: [ { kind, source, owner, subscribedBy[] } ]
  record: transcript refs, events, artifacts, call policy
```

Rules:

- **Identity is stable and namespaced.** Humans use their Aviary user id;
  agents use their Aviary agent id. `kind` never changes routing or token
  mechanics.
- **Capabilities are declared per runtime/participant.** An agent can be
  audio-only today (`audio`), and later gain `video`, `screen`, vision
  subscription, or tool-control capabilities without changing the call model.
  A human typically has `audio`, `video`, `screen`, `captions`.
- **Grants are computed from the access matrix and call policy**, then embedded
  in the participant's short-lived LiveKit JWT. A participant cannot join a
  room, publish a track or subscribe to another participant unless the grant
  says so.
- **Presence and invitations are symmetric.** Humans and agents both ring,
  accept/decline (agents may auto-accept by policy), join, mute, leave and
  reconnect. An agent can invite a human; a human can invite an agent; an
  agent can invite another agent.
- **No separate “agent voice mode”.** A voice call with an agent is a room
  where one participant is an agent whose cursor happens to be backed by a
  voice worker adapter.

## 4. Architecture

```
Browser / macOS shell / Android PWA
  │  HTTPS/WSS: Aviary API, call control, tokens, captions
  │  WebRTC (Opus audio; VP8/H.264/AV1 video; data channel)
  ▼
Aviary bridge (existing AWS EC2 + ALB/CloudFront for API)
  │  - auth, access matrix, privacy/tag filtering
  │  - call registry + invitations + ringing/presence
  │  - LiveKit room creation + short-lived JWT minting
  │  - webhooks, call records, transcript attachment, unread/push
  │
  │  server API (HTTPS) for room administration, no media
  ▼
LiveKit SFU + embedded TURN   (dedicated EC2/EIP or NLB; same region)
  ▲                          ▲
  │ WebRTC/Opus/video        │ outbound WebRTC/Opus (and later video)
  │                          │
Browser participants     Agent media adapter / native agent participant
  │
  └─ outbound WSS control link to bridge: call events, transcripts, replies
```

### Components

1. **Aviary bridge (control plane).**
   - Extends the existing HTTP API and auth. All existing sessions, access
     matrix, service accounts, and admin console remain the source of truth.
   - Adds a call service: create call/room, invite participants, issue
     participant tokens, handle accept/decline/leave, track presence, accept
     LiveKit webhooks, persist call records/transcripts.
   - Never carries media. Its LiveKit API calls are small HTTPS requests.
   - Keeps a persistent outbound control connection (WSS) to known agent
     runtimes/voice workers so agents can be rung without inbound exposure.

2. **LiveKit SFU + TURN (media plane).**
   - Dedicated public endpoint (e.g. `rtc.aviary.example.com`) with DNS to an
     Elastic IP or NLB; not behind CloudFront/ALB.
   - Terminates WebRTC per participant, forwards selected tracks, handles ICE,
     packet loss, jitter, simulcast. Embedded TURN/TLS provides fallback when
     UDP/ICE is blocked.
   - No transcoding by default; Opus audio and simulcast video are negotiated
     and adapted by clients/SFU. This keeps a small EC2 instance sufficient for
     the expected concurrency.

3. **Browser clients.**
   - Use the LiveKit JS SDK (or equivalent WebRTC client wrapper) for mic,
     camera, screen share, mute, device switching, reconnect and playback.
   - Call UI: participant list/presence, incoming-call banner, accept/decline,
     call controls, live captions/transcript, “open chat”/session link.
   - Existing browser-local echo-aware barge detector remains a fallback/augment
     to WebRTC AEC. In a WebRTC client, barge-in is implemented by ducking/
     stopping playback and sending a control event; the agent adapter cancels
     TTS and resets its listener.

4. **Agent media adapter (today) / native agent participant (future).**
   - Adapter runs on the inference host and connects
     outbound to LiveKit as a participant and outbound to the bridge for
     control.
   - Subscribes to user audio; converts Opus → PCM; runs streaming RNNT + VAD;
     sends utterance text to bridge; bridge routes the turn through the agent's
     harness adapter; reply text comes back; Qwen3-TTS streams audio back as an
     Opus track.
   - A future agent with its own realtime audio/video stack joins the same room
     directly, with the same participant identity/capability grants.
   - Media adapter protocol should be generic across harnesses: `audio in`,
     `transcript out`, `answer text in`, `audio/video out`, `interrupt`, plus
     capability metadata. Harness-specific text/tool call details stay in the
     harness adapter.

5. **Harness adapters.**
   - Aviary stays harness-agnostic. An agent participant is backed by a
     harness/runtime adapter; DSH is one adapter. The adapter handles session
     create/message/interrupt/events and delivery directives.
   - Agent memory, tools, persona and authorization remain owned by the harness
     and Aviary's existing policy layer.

## 5. Call flows

### 5.1 Human places an agent call

1. Browser calls `POST /api/calls` with target `agent:<id>` and desired media
   (`audio`, optionally `video` if the agent has that capability).
2. Bridge checks authentication + access matrix + privacy/tag rules; creates
   room; creates/attaches a call record; locates a live agent participant or
   queues a wake/invite over the agent's outbound control channel.
3. Bridge sends a LiveKit join token to the browser; user joins the room.
4. Agent runtime accepts by policy or explicit action; adapter/native client
   joins the room with a token minted with agent identity and capabilities.
5. User audio flows browser → SFU → agent participant. Agent audio flows
   agent → SFU → browser.
6. Speech turns run through the adapter/harness; transcripts stream to the
   bridge and the call UI.
7. End: either side leaves, bridge closes room/call record, removes tokens,
   updates session/unread metadata.

### 5.2 Agent places a human call

1. Agent tool calls a bridge API (or harness-mediated action) with target
   `user:<id>` and purpose.
2. Bridge checks the agent's calling capability + access matrix; creates room;
   emits invite/ring to the human's active devices over existing push/WS
   infrastructure, subject to privacy and quiet-hours/notification policy.
3. Human accepts → bridge mints token → human joins room. Agent joins when
   accepted (or joins a waiting room option if product wants it).
4. Same media and transcript flow as above. Decline/timeout produces a normal
   missed-call record/notification.

### 5.3 Human↔human and agent↔agent

Identical room and invitation flow with two participants. 1:1 can negotiate P2P
ICE first if both clients support it, falling back to SFU/TURN; defaulting to
SFU is simpler and still cheap at this scale. Group calls always use the SFU.

### 5.4 Voice turn inside a call

```
User audio track (Opus)
  → SFU → adapter (decode to 16 kHz PCM)
  → RNNT draft transcript + VAD segmentation
  → final transcript over bridge control WS
  → bridge → harness adapter → DSH turn (tools/memory/persona)
  → reply text → adapter (TTS streaming, first audio ~200 ms after reply)
  → Opus audio track → SFU → user
```

- **Barge-in:** user starts speaking over agent audio → browser detector (or
  WebRTC AEC/energy signal) stops local playback and publishes a data/control
  message; bridge cancels pending TTS/answer; adapter resets listener and
  begins capturing the interrupting utterance; stale audio sent after the
  interrupt is dropped.
- **Superseding while agent thinks:** a new utterance resets the pending
  harness turn (`interrupt`), no filler phrases by default.
- **Silence/endpoint:** short VAD endpoint (target ≤500 ms) balances natural
  turn-taking with responsiveness.
- **Transcripts:** live captions stream over the room data channel/control WS;
  final call transcript is attached to the Aviary call/session record.

### 5.5 Sessions and chat continuity

- A call is a first-class Aviary record and should link to the participants'
  conversation/session history. Each agent participant's text turns can appear
  in that agent's normal session transcript (or a dedicated call transcript
  linked to it), preserving context and memory when the user returns to chat.
- Messages, tool results, summaries and artifacts produced during the call are
  ordinary Aviary history, subject to the same access/privacy rules.
- Reconnecting during a call should rejoin the same room without creating a
  duplicate call; ending a call does not delete its transcript.

## 6. Protocols and data contracts

### Bridge HTTP (conceptual)

- `POST /api/calls` — create a call and invite participants.
  `{ target: "agent:<id>" | "user:<id>" | { group: [...] }, media: ["audio"] }`
  → `{ callId, room, joinToken, expiresAt }`
- `POST /api/calls/:id/invite` — add participant
- `POST /api/calls/:id/join` — fresh short-lived token (reconnect/device switch)
- `POST /api/calls/:id/accept` / `decline` / `leave` / `end`
- `GET /api/calls/:id` — state, participants, presence, capabilities, grants
- `GET /api/calls` — active/recent calls filtered by user permissions
- LiveKit webhooks: room started/finished, participant joined/left,
  track published/unpublished, egress/recording events.

### Tokens

- LiveKit JWT minted for one room, one identity, short TTL (minutes),
  `canPublish`, `canSubscribe`, `canPublishData` and source restrictions derived
  from call policy + participant capabilities.
- Tokens are scoped by participant identity; there is no separate token type
  for humans vs agents.
- Agent tokens are issued only after bridge verifies the agent's call
  capability and the target access cell. No long-lived media credentials are
  given to clients.

### Control/data channels

- Room data channel topics: `captions`, `transcript`, `call.control`,
  `tool`/`artifact` (if needed), `participant.state`.
- Agent outbound control connection:
  - bridge → agent: `call.invited`, `call.accepted`, `call.ended`,
    `answer.text`, `control.interrupt`, `transcript.final`
  - agent → bridge: `agent.online`, `call.accept/decline`, `transcript.delta`,
    `transcript.final`, `agent.speaking`, `call.error`, capability updates.
- The media adapter's local protocol (currently the `dsh-voice` sidecar WS
  protocol) can be mapped onto these messages: `audio.append` ↔ WebRTC audio
  track frames; `user_utterance` ↔ `transcript.final`; `answer` ↔
  `answer.text`; `interrupt` ↔ `control.interrupt`.

## 7. Media and inference details

### Audio

- Opus negotiated by WebRTC; typical 32–48 kbps conversational audio.
- Browser: WebRTC AEC/NS/AGC with getUserMedia; the existing envelope-based
  barge detector remains available if browser AEC is weak (especially
  embedded/Electron browsers).
- Adapter: decode Opus to 16 kHz mono PCM → RNNT/VAD; TTS output 24 kHz mono
  → Opus encode; first audio chunk should start within a few hundred ms of
  harness reply.
- Echo safety: WebRTC AEC handles most speaker audio; adapter retains a
  short-duration server-side guard while assistant audio is being published,
  cleared by barge-in/interrupt and an explicit tail.

### Video

- VP8/H.264/AV1 with simulcast preferred; no server transcoding.
- Browser camera publishing is capability-gated (`video`). Video is only
  forwarded to participants that subscribed; an audio-only agent adapter does
  not subscribe video unless its harness has vision/video capability.
- Future agent video: the same participant/track model covers a generated
  avatar stream, screen capture, or camera from an embodied agent. Vision
  models consume subscribed frames as a separate capability; Aviary does not
  care how the agent produces them.
- Bandwidth is the main variable cost; default 720p ~1 Mbps per stream.

### Concurrency and compute

- LiveKit SFU handles multiple concurrent rooms on a small dedicated instance
  at this scale; media forwarding is cheap in CPU, egress bandwidth is the
  main cost.
- Agent voice inference (VoiceChat RNNT + Qwen TTS) is the serialized tail:
  the current prototype handles **one active call at a time** per worker.
  Multiple overlapping agent calls need worker concurrency/queueing (multiple
  workers, batching, or additional GPU capacity).
- If the inference host stays on a home machine, the hop to AWS adds
  latency and depends on home upstream; if usage grows or multi-user latency
  becomes unacceptable, move the worker to a GPU EC2 instance in the same
  region as the SFU/bridge. The call/media protocol does not change.

## 8. Security, privacy and permissions

- **Authentication:** use existing Aviary user auth for browser call APIs and
  WebSocket/data-channel auth; agent workers use service-account/worker tokens
  scoped to their agent identity and outbound connection.
- **Authorization:** every call creation, invite, join and track grant checks
  the existing access matrix (human↔agent, agent↔agent, human↔human) and
  privacy/session-tag rules. Capability flags (e.g. agent may initiate calls)
  are explicit policy, not code assumptions.
- **Bridge executes no media:** LiveKit API key/secret stays in AWS Secrets
  Manager/SSM; bridge mints short-lived tokens only. Media crosses SFU; the
  bridge sees call metadata/transcripts, not audio/video packets.
- **Media encryption:** WebRTC DTLS-SRTP on every leg. SFU terminates media
  unless application-level E2EE is enabled; if E2EE is required for specific
  call types, design key exchange via the bridge/data channel and accept that
  server-side transcription/summarization would need participant-side or
  client-side processing.
- **Recording/transcripts:** off by default. Transcripts are generated for
  Aviary context and stored subject to the same retention and access rules as
  chat; optional recording to S3 is explicit, consented, encrypted and
  access-controlled. No leftover helpers/credentials on shared agent hosts.
- **Abuse/rate controls:** token TTL, per-user call/concurrency limits, ring
  spam protection, room name entropy, token audience/scope restrictions,
  webhook signature verification, protected SFU security groups.
- **No tailnet dependency for users:** agent hosts and the Studio make outbound
  TLS/WebRTC connections only; no inbound firewall exposure, no VPN client.

## 9. AWS deployment

### Resources

- **New SFU EC2** (same region as existing bridge; e.g. `c7g.medium`–`c7g.large`
  class, ARM64 LiveKit binary) with:
  - Elastic IP or NLB; Route 53 record `rtc.<domain>`; TLS cert via ACM+NLB
    or host cert (Let's Encrypt); SSM Session Manager admin.
  - Security group: TCP 443/TLS signaling+TURN-TLS, LiveKit UDP media range,
    TURN UDP/TCP as configured; no public SSH; outbound HTTPS for updates.
  - systemd unit + LiveKit config; `use_external_ip: true`; TURN enabled on the
    same host/instance (avoid duplicating egress via separate TURN).
  - CloudWatch logs/metrics, health check, patching; instance replacement is
    cheap because rooms are ephemeral.
- **Existing bridge EC2 (`t4g.small`)**: add LiveKit server SDK dependency,
  call/token endpoints, webhooks, outbound agent control connections. Small
  CPU/network increase; no media traffic.
- **Existing CloudFront/ALB**: serve app/API/token endpoints only; do not
  attempt to proxy WebRTC UDP/SRTP. Keep WebSocket APIs compatible with
  existing idle timeout/keepalive behavior.
- **Studio/agent inference host**: outbound WebRTC to SFU + outbound WSS to
  bridge. Later optional GPU EC2 worker in the same VPC.
- **Secrets/config:** LiveKit API key/secret, bridge signing keys, worker
  tokens in Secrets Manager/SSM; config in deployment config, not repo code.
- **CI/CD:** add a separate CloudFormation/Terraform or cloud-init/service
  recipe for the SFU; don't overload the existing app deployment CD (though its
  GitHub Actions OIDC role can be extended to update the SFU host). Monitor
  cert expiry and LiveKit version.

### Deployment topology notes

- One SFU instance + EIP is the simplest start; NLB gives a stable IP and
  ACM-managed TLS but adds ~$16–20+/month and more networking config.
  Use direct EIP + host TLS first if minimizing cost; move to NLB when
  reliability/scale requires.
- TURN TLS on 443 is important for restrictive networks; verify UDP fallback
  works from home/mobile networks.
- Multi-node LiveKit + Redis is a later HA step; rooms are ephemeral so a
  single-instance restart only drops active calls (clients show reconnect/
  call ended). Acceptable for initial internal use; add a maintenance window
  and alerting.

## 10. Cost model (3–5 users, 2–3 hours/day)

Assumptions: 180–450 user-hours/month; incremental new SFU tier; existing
bridge/CloudFront/ALB/S3 unchanged; AWS us-east-1 list prices before taxes.

### Fixed costs

| Item | Monthly |
|---|---:|
| SFU EC2 (`c7g.medium`–`c7g.large` class) | ~$25–55 |
| EBS ~20 GB, snapshots | ~$2 |
| Elastic IP/public IPv4 | ~$3.60 |
| Route 53 record | ~$1–2 |
| CloudWatch/logs/SSM | ~$1–5 |
| **Fixed total** | **~$30–65** (add ~$16–20+ if NLB) |

### Data transfer

EC2 egress to internet ~$0.09/GB after the first ~100 GB/month (inbound free;
regional pricing may vary).

- Audio: ~0.018 GB per stream-hour; agent call ~0.036 GB/user-hour → **~7–16
  GB/month** (~$2 or less).
- Video at ~1 Mbps per received stream: ~0.45 GB/stream-hour.
  - 1:1: ~0.47 GB/user-hour → **~85–210 GB/month**.
  - 3-way group: ~0.94 GB/user-hour → **~170–420 GB/month**.
  - 5-way group: ~1.87 GB/user-hour → **~340–840 GB/month**.
  - Scale linearly with codec bitrate/resolution (1.5 Mbps ≈ 1.5×; 480p ≈
    0.5×). Co-locate TURN on the SFU to avoid duplicate egress.

### All-in estimates

| Usage | Monthly AWS | Notes |
|---|---:|---|
| Audio-only (agent voice / human audio) | **~$30–70** | fixed costs dominate |
| 1:1 video, 720p ~1 Mbps | **~$45–100** | bandwidth adds ~$8–20 |
| 3-way group video | **~$50–120** | same small SFU, more egress |
| 5-way group video, heavy | **~$80–180** | larger instance/NLB if needed |

Not included: Studio electricity (~$5–15/month at 10–15 h/day), developer time,
optional S3 recording storage, managed LiveKit Cloud (quote per
participant-minute; same order likely), and a cloud GPU if inference moves off
the Studio (g5 class roughly $1/hr on-demand; $300–450/month for 300–450
running hours, more if 24/7).

Cost per call-hour at this scale is roughly **$0.10–0.40**, depending on video
mix. The real investment is engineering and operational ownership, not AWS.

## 11. Use-case assessment: is it worth it?

### Strong case

- **Daily hands-free work with agents.** 3–5 users × 2–3 hours/day is
  180–450 user-hours/month — voice is not an occasional novelty; it is a
  primary interface. At that usage, AWS cost is trivial compared with user
  time and engineering cost.
- **Agent memory/tools are the differentiator.** Voice lets someone ask an
  agent to inspect systems, look up context, run actions and follow up while
  away from the keyboard. The text transcript/session continuity keeps the
  conversation part of Aviary history.
- **Unified rooms avoid a second product.** The same primitive supports a
  user calling an agent, an agent calling a user with a notification, two
  agents collaborating, or a small mixed human+agent group; access matrix,
  privacy and audit apply uniformly.
- **Accessibility/hands-busy contexts** and agent-initiated calls (incident
  alerts, scheduled check-ins, follow-ups) are concrete use cases that chat
  alone does not serve well.
- **Cost is low relative to alternatives.** A dedicated LiveKit EC2 + TURN is
  comparable to a few subscriptions; cheap per call-hour; no tailnet/VPN
  support burden; scales to a few concurrent rooms on the same tier.

### Weak or insufficient case

- **Occasional voice chats** (a few hours a week) or “nice to have” usage:
  existing chat/voice notes are enough; do not commit to SFU/ops scope yet.
- **Replacing human-only video calls:** FaceTime/Zoom/Meet are already free
  and familiar; building a general human-only video-call UI is a large feature
  for weak differentiation unless agent participation/session continuity is
  central.
- **Agent video now:** agents publishing video/avatar or understanding video
  is future speculation; audio-first validates the interaction first. Building
  video before audio usage is proven spends effort on a hypothesis.
- **Inference concurrency mismatch:** if two or more simultaneous agent calls
  are common, the current single-call Studio worker needs a worker scheduler
  or GPU upgrade; that engineering may outweigh the initial call feature.
- **Operational burden:** running a public realtime media tier brings TLS
  renewal, security patching, TURN/NAT testing, latency monitoring and 24/7
  failure modes. If nobody owns that, managed LiveKit Cloud is a better first
  step before self-hosting.

### Decision gate

Before committing to full video/agent-video scope, run an audio-first unified
call MVP and measure for ~4 weeks:

- Is real usage sustained (e.g. ≥ 2–3 users active weekly, ≥ 5–10 call-hours/
  week, repeat usage week over week)?
- Do users use voice for tasks that would otherwise be chat/phone/Zoom?
- Do barge-in, latency, echo and call quality meet expectations across the
  actual browsers/devices (including in-app browser, macOS shell, Android PWA)?
- Which additional capabilities do users actually request: human video, agent
  video, screen share, group rooms, agent-initiated calls, recording?

Proceed to video/agent-video expansion only if there is clear pull (e.g. a
majority of active callers request video or agent participation beyond
audio). Otherwise keep the SFU tier audio-only; it is cheap and supports
human audio and agent voice calls immediately.

## 12. Phased plan

1. **Phase 1 — Audio-first unified calls (1–2 weeks).**
   - Unified call/participant bridge API + tokens + access/privacy checks.
   - LiveKit SFU+TURN EC2 in AWS, DNS/TLS/security groups, monitoring.
   - Browser call UI (call/incoming/accept/mute/interrupt/captions/call end).
   - Agent media adapter on Studio outbound to LiveKit + bridge control; map
     current RNNT/VAD/Qwen TTS/barge loop; DSH harness adapter uses existing
     session contract.
   - Call record/transcript linked to Aviary session; reconnect basic path.
2. **Phase 2 — Human audio/video + ringing/presence (2–4 weeks).**
   - Camera/screen tracks, device selection, ring/push notifications for
     incoming calls, multi-device join, mobile/PWA/macOS shell testing.
   - Agent-initiated calls via bridge invitation API and policy.
   - LiveKit webhooks, call history UI, failure/timeout/decline UX.
3. **Phase 3 — Agent media expansion and scale.**
   - Native agent WebRTC participants; agent video/avatar/screen tracks and
     vision subscription; group rooms; optional recording/E2EE.
   - Worker concurrency/GPU scheduler; multi-node SFU/Redis if usage grows.
   - Billing/quota/abuse controls, observability dashboards, cost alarms.

## 13. Open questions

- Are users genuinely going to spend 2–3 hours/day on calls, or is that an
  aspiration? Who are the first 3–5 users and what tasks will they call about?
- Must agents be able to **initiate** calls/notifications, or only receive?
  What auto-answer/decline/quiet-hours policy is needed?
- Is video required at launch for humans? For agents? Screen share priority?
- What is the privacy requirement for media/transcripts — is server-side SFU
  media handling acceptable, or is E2EE required for some call types?
- Should voice turns live in the agent's normal session transcript, a separate
  call record, or both? How does unread/push behave after a call?
- Does the inference host stay on the Studio or move to a cloud GPU? What is
  acceptable concurrent agent-call capacity?
- Is the call UI in the main Aviary chat shell, a dedicated call view, or a
  popped-out window? How do mobile/PWA/macOS shells handle background audio,
  permission prompts and notifications?
- Which team owns the realtime media tier (TLS, TURN, patching, on-call) if
  self-hosted vs managed LiveKit Cloud?
- What is the cost ceiling/measurement for decision? Current estimate ~$30–100/
  month at the assumed usage; confirm AWS region/pricing and egress allowances.

## 14. Current prototype reference

Outside this repo, the standalone `dsh-voice` prototype validates the voice
loop that the agent media adapter will wrap:

- VoiceChat-11B (4-bit MLX) streaming RNNT ears + VAD (~400 ms endpoint).
- Qwen3-TTS CustomVoice 24 kHz streaming mouth, first audio ~0.16–0.23 s after
  DSH reply; voice/persona via `voiceStyle` + DSH `[voice: …]` delivery cues.
- Browser-local echo-aware barge detection during assistant speech, with
  stale-audio suppression and immediate interrupt/cancel.
- Metrics logging (utterance/DSH/TTS/barge/playback/echo) used to tune the
  loop.
- Known limits: single active call per sidecar, one host, English-only
  RNNT, no auth/persistence, no multi-worker scheduling; all are addressed in
  this design for Aviary integration.
