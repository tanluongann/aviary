// Canonical model — SPEC.md §2. This file is the contract: if a field is not here, the UI may not
// depend on it, and a connector that cannot produce a field leaves it undefined rather than guessing.

export type Origin = "session" | "task";

export interface ModelRef {
  provider: string;
  model: string;
}

/**
 * Something an item carries besides text. `ui` is a rendered payload (OpenUI/HTML), while `image`,
 * `video`, `audio` and `file` are bytes served by the harness — the window never assumes it can read
 * them itself.
 */
export interface Attachment {
  id: string;
  kind: "image" | "video" | "audio" | "file" | "ui";
  /** where the bytes come from, relative to the connector */
  url: string;
  mime?: string;
  alt?: string;
  title?: string;
  durationMs?: number;
  /** the stored byte count, when the connector knows it (note attachments) */
  size?: number;
  /** for `ui`: the markup to render in a sandbox, capped by the harness */
  html?: string;
  /** a panel artifact this attachment opens (a panel-placed file leaves a link in the timeline) */
  artifact?: string;
}

/**
 * A voice note a person is sending. The browser holds the bytes as a Blob; a connector turns it into
 * whatever its harness accepts (the bridge sends base64 in the message body).
 */
export interface OutgoingAudio {
  blob: Blob;
  mime: string;
  durationMs?: number;
}

/**
 * A file a person is sending. The browser holds the bytes as a Blob; a connector turns it into
 * whatever its harness accepts. `name` is the human's filename; the harness owns making it safe on
 * its own disk — the window never learns a path.
 */
export interface OutgoingFile {
  blob: Blob;
  name: string;
  mime: string;
}

/** A file already promoted in object storage; a message carries this reference, never the bytes. */
export interface UploadedFile {
  id: string;
  name?: string;
  mime?: string;
  size?: number;
  url?: string;
}

/** A participant on either side of a session (the hub's `{kind, id, name?}` vocabulary). */
export interface SessionParty {
  kind: "human" | "agent" | "system";
  id: string;
  name?: string;
  avatar?: { hue?: number; initials?: string; image?: string };
}

/** Who actually wrote a line, when the harness can say (multi-participant chats, CLI/Feishu ingress). */
export type ItemSender = SessionParty;

export interface SessionItem {
  id: string;
  /** who produced it: the human, the agent, or a tool */
  role: "user" | "assistant" | "tool";
  /** the actor behind the line; absent keeps the one-to-one default (assistant → agent, user → you) */
  sender?: ItemSender;
  text: string;
  /** tool items are collapsible and carry a state */
  tool?: { name: string; state: "start" | "end"; summary?: string };
  /** the model that served this turn, recorded per turn — the source of truth for model history */
  servedBy?: ModelRef;
  /** true when the harness refused it: the line stays on screen so nothing is silently lost */
  undelivered?: boolean;
  /** pictures, voice notes, files and UI payloads the harness attached to this item */
  attachments?: Attachment[];
  at: string; // ISO
}

export interface Artifact {
  id: string;
  kind: "html" | "url";
  title: string;
  /** HTML can be inline or deferred to the URL. */
  html?: string;
  url?: string;
  /** A change token for file-backed HTML. */
  revision?: string;
  /** the agent asked this panel artifact to surface when it was created; absent means a click */
  open?: "auto" | "manual";
  /** the session it was sent from, so auto-open is scoped to that conversation */
  sessionId?: string;
}

export interface Approval {
  id: string;
  sessionId: string;
  title: string;
  detail: string;
  options: string[];
  expiresAt?: string;
}

/** One independently progressing job inside a session (a render, an upload, a build). */
export interface TaskProgress {
  /** the agent's stable key: an update with the same id moves this task, never creates another */
  id: string;
  label: string;
  percent?: number;
  /** seconds from `updatedAt`; the client counts down and can mark an overdue estimate */
  etaSeconds?: number;
  state: "active" | "done" | "failed";
  /** when the task first appeared */
  at: string;
  /** when this estimate/label/state last changed */
  updatedAt: string;
}

/**
 * The harness's last turn ended in an error. A refused model call, a transport failure and a provider
 * content policy all land here: the UI shows it as a failure, not as a silent idle turn.
 */
export interface SessionError {
  /** the harness/provider's own words, safe to show */
  message: string;
  /** when the failing turn ended */
  at?: string;
  /** the harness's machine code (`INVALID_REQUEST`, `TIMEOUT`, aerie's task status…) */
  code?: string;
  /** a turn number where the harness reports one */
  turn?: number;
}

export interface Session {
  id: string;
  title: string;
  /** at most one per (agent, runtime): aerie's scope="conscious" */
  primary: boolean;
  /** can a human send into it? task-shaped sessions are usually false */
  acceptsTurns: boolean;
  /**
   * who started or binds this session. `aviary` and `feishu` are a human talking to the agent;
   * `dreaming` is the agent's nightly lane; `a2a` is a conversation between agents, with a peer or a
   * delegation (the window labels it `peer`; agents message each other with the `aviary` client); `other` is the agent's own system session or anything unattributable. Only `aviary`
   * is writable from the window — the others have a different return channel.
   */
  surface?: "aviary" | "feishu" | "dreaming" | "a2a" | "other";
  /** for an `a2a` session, the counterparty agent (a peer conversation carries its sender) */
  peer?: { id: string; name?: string };
  /**
   * Who the session is between, when the other side is not an implied agent. A note to self has the
   * signed-in human as both sender and recipient; its items carry the same human as `sender`.
   */
  sender?: SessionParty;
  recipient?: SessionParty;
  /** self-session shelf hints: a short excerpt of the newest line, and the number of entries */
  preview?: string;
  entryCount?: number;
  /** the hub thread this pair session or chat belongs to, when the harness plugin knows it */
  threadId?: string;
  /** a hub-only A2A thread's latest request state (display only; not a harness status) */
  hubState?: string;
  origin: Origin;
  /** union of harness vocabularies, rendered as a chip */
  status?: string;
  /**
   * Window-local, never sent by a plugin: the page has put the human's line on screen and is waiting
   * for the bridge to acknowledge it. It separates "focusing" (handing over) from "thinking" (the
   * harness has the message and is processing it).
   */
  focusing?: boolean;
  /** closed in Aviary (a chat by its harness, a note by its owner): hidden from the rail's open list,
   *  still reachable behind the closed filter and reopenable */
  closed?: boolean;
  /** the agent's own tags on this session (e.g. `nsfw`, `intimate`), written through its plugin */
  tags?: string[];
  /** the last turn ended in an error; absent after a successful turn or while one is running */
  lastError?: SessionError;
  /** only tasks populate this; until is always a deadline */
  waitingOn?: { label: string; until?: string };
  model?: ModelRef;
  context?: { usedTokens: number; windowTokens: number };
  /** who holds the write handle; a held lease disables the composer */
  lease?: { holder: string; since: string };
  lineage?: { parentId?: string };
  items: SessionItem[];
  /** agent-declared jobs for this session; display-only, never part of the model's history */
  progress?: TaskProgress[];
  artifacts: Artifact[];
  approvals: Approval[];
  /** this conversation's own colour, if it has one — it wins over the agent's default */
  theme?: ChatTheme;
  createdAt: string;
  /** when the harness last wrote to this session — the clock a row shows */
  updatedAt?: string;
  /** when the connector last read this session from the harness — freshness, not activity */
  asOf: string;
  /** older lines exist than this page shows: ask `getSession` with `cursor` for them */
  hasMore?: boolean;
  /** the oldest line in this page; passing it back returns the page before it */
  cursor?: string;
}

/**
 * One recurring or one-shot job a harness holds for an agent: a cron, a daily brief, a dream pass, a
 * reminder. The harness plugin formats the cadence and supplies the times; the client only reads them.
 */
export interface Schedule {
  id: string;
  title: string;
  /** the harness's own rule kind (`cron`, `daily`, `weekly`, `every`, `at`, `after`, `dreaming.daily`, `a2a.digest`, …) */
  kind?: string;
  /** the cadence as the harness words it: "daily 17:00 · Asia/Shanghai", "cron 0 4 * * *" */
  cadence?: string;
  /** the next occurrence, when the harness knows it (ISO) */
  nextAt?: string;
  /** the most recent delivery or run, when the harness knows it (ISO) */
  lastAt?: string;
  /** false when the schedule exists but is switched off; absent means active */
  enabled?: boolean;
  /** the session a reminder delivers into, when it is bound to one */
  sessionId?: string;
  /** an extra target the schedule names (an aerie digest's peer id) */
  target?: string;
}

export interface Runtime {
  id: string;
  kind: "aerie" | "dsh" | "openclaw" | "codex" | string;
  host: string;
  instance: string;
  endpoint: string;
  reachable: boolean;
  /** last successful read when unreachable */
  lastSeenAt?: string;
  /** how this runtime is being read: a plugin is the target, a CLI or a file read is the fallback */
  implementation?: "plugin" | "cli" | "file";
  /** the word for that fallback when one is in use ("log", "SQL", "cli"); silence means a plugin answered */
  readVia?: string;
  /** the session the harness calls its main one, when it has one (aerie's conscious, a DSH binding) */
  primarySessionId?: string;
  /**
   * What the harness says is scheduled for this agent (`GET /schedules`). Absent means the harness does
   * not report schedules; an empty list means it reports none.
   */
  schedules?: Schedule[];
  capabilities: Capabilities;
}

export interface Capabilities {
  /** can the harness make a new session on request */
  createSession?: boolean;
  /**
   * can a human's message be delivered at all. Absent means yes; `false` while the harness is only being
   * read — a fallback (log, store, CLI) has no write path, so the field must not promise one (SPEC §3.1)
   */
  send?: boolean;
  /** can a message be delivered mid-turn (a steer) rather than refused */
  steering?: boolean;
  /** can the harness stop a running turn (or task) on request */
  interrupt?: boolean;
  /**
   * does the harness report per-task progress for a session (the work rail's task pill). A harness
   * without it simply never sends `progress`; the rail stays absent rather than guessing from tools.
   */
  progress?: boolean;
  /**
   * can a message carry an audio part, so a voice note reaches the agent as sound. Absent/false means
   * the mic may still dictate text, but the audio itself has no delivery path.
   */
  audioInput?: boolean;
  /**
   * can a message carry files, and does the harness make their bytes readable to its agent. Absent/false
   * means the composer offers no paperclip; a file with nowhere to go is not a feature.
   */
  files?: boolean;
  /**
   * does the model itself see an image part (vision), rather than an image arriving as a file on disk.
   * This is a claim about the model, not about the transport; false is the honest default.
   */
  images?: boolean;
  sessions: boolean;
  primarySession: boolean;
  tasks: boolean;
  approvals: boolean;
  artifacts: boolean;
  modelSwitch: boolean;
  streaming: "sse" | "poll" | "none";
}

/**
 * A conversation's own colour, declared by the agent (or set by the human for that agent). The *hue*
 * is the identity; explicit per-scheme overrides exist for agents whose brand colour is not expressible
 * as a hue. The avatar may carry its own hue and initials, both falling back to the chat's.
 */
export interface ChatTheme {
  /** 0-359 — tints the agent's voice in the transcript, its tool glyphs, the send action */
  hue?: number;
  /** CSS colour strings; win over the hue in that scheme */
  dark?: { text?: string; icon?: string };
  light?: { text?: string; icon?: string };
  avatar?: {
    hue?: number;
    initials?: string;
    /**
     * A picture the connector serves, same-origin — it replaces the monogram in the same box, and an
     * animated gif animates. Absent means the monogram (the agent's initials on its hue).
     */
    image?: string;
  };
}

/**
 * The voice an agent configured for itself (its own `voice.json` / `aviary-voice.json`, read by its
 * plugin): the ElevenLabs voice id replies are read aloud in and calls sound like, with an optional
 * model override. Absent means the person's read-aloud choice / the bridge default applies.
 */
export interface AgentVoice {
  voiceId: string;
  modelId?: string;
}

export interface Agent {
  id: string;
  name: string;
  /** the agent's own voice for read-aloud and calls; absent means no voice of its own */
  voice?: AgentVoice;
  /**
   * Labels the agent and its admins share to say what it is for. Present only when the harness can
   * hold tags (its plugin serves /tags); absent means "this harness has no tags", never "none".
   */
  tags?: string[];
  /** may the signed-in human edit the tags here (the per-agent manage grant) */
  canTag?: boolean;
  runtimes: Runtime[];
  /** the conversation's colour identity; absent means "derive it from the agent id" */
  theme?: ChatTheme;
}

/**
 * A note to self: the signed-in human's own session-shaped thread. It is not a harness session — no
 * agent, grant or event stream — and only its owner ever sees it (SPEC §2.8). Every item is the
 * person's own line; voice and file attachments make it behave like a writable `aviary` session.
 */
export interface NoteItem {
  id: string;
  role: "user";
  text: string;
  /** the bridge's clock, ISO */
  at: string;
  attachments?: Attachment[];
}

/** One note session owned by the signed-in principal; private to that person. */
export interface Note {
  id: string;
  /** an explicit rename, or empty until derived from the first item */
  title: string;
  items: NoteItem[];
  /** user-owned labels; `nsfw`/`intimate` mark the note sensitive for public mode */
  tags?: string[];
  /** HTML documents the person attached to the note (sandboxed in the content panel) */
  artifacts?: Artifact[];
  /** closed for the rail: hidden from the open list, still kept and reopenable */
  closed?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** A note as the rail lists it: the thread without its items. */
export interface NoteSummary {
  id: string;
  title: string;
  /** a short excerpt of the newest item */
  preview?: string;
  entryCount: number;
  createdAt: string;
  updatedAt: string;
  tags?: string[];
  /** closed for the rail: hidden from the open list, still kept and reopenable */
  closed?: boolean;
}

/** What PATCH /api/notes/:id accepts: a new title and/or a new tag list. */
export interface NotePatch {
  title?: string;
  tags?: string[];
}

/** One participant in an A2A hub thread. */
export interface HubParticipant {
  kind: "agent" | "human" | "system";
  id: string;
  name?: string;
  role?: string;
  joinedAt?: string;
}

/** A hub request as the thread views carry it: who asked whom, and where the lifecycle stands. */
export interface HubRequestSummary {
  id: string;
  requester: { kind: string; id: string };
  target: { kind: string; id: string };
  intent?: string;
  state: string;
  stateSource?: string;
  error?: string;
  reason?: string;
  createdAt?: string;
  updatedAt?: string;
  completedAt?: string;
  metadata?: Record<string, unknown>;
}

/** One typed part of a hub message; file parts carry a signed `url` when the bridge read them for us. */
export interface HubMessagePart {
  type: "text" | "data" | "file" | "artifact";
  text?: string;
  data?: unknown;
  objectId?: string;
  /** an artifact part: the sender's artifact identity, for the peer's client to render it */
  artifactId?: string;
  sessionId?: string;
  title?: string;
  name?: string;
  mime?: string;
  size?: number;
  url?: string;
  expiresAt?: string;
}

/** One immutable message in a hub thread (request, progress, result, error, note…). */
export interface HubMessage {
  seq: number;
  id: string;
  threadId: string;
  requestId?: string;
  sender: { kind: string; id: string };
  kind: string;
  parts: HubMessagePart[];
  metadata?: Record<string, unknown>;
  createdAt: string;
}

/** A hub thread as the agent page lists it: participants, latest request state and counts. */
export interface HubThreadSummary {
  id: string;
  title?: string;
  createdAt: string;
  updatedAt: string;
  metadata: Record<string, unknown>;
  participants: HubParticipant[];
  latestRequest?: HubRequestSummary;
  messageCount?: number;
  lastSeq?: number | null;
}

/** A hub thread with its messages and requests, for the read-only thread view. */
export interface HubThreadDetail {
  thread: HubThreadSummary;
  participants: HubParticipant[];
  messages: HubMessage[];
  requests: HubRequestSummary[];
}

/** The human operating this window. One assumed principal today; the shape OIDC will keep. */
export interface CurrentUser {
  id: string;
  name: string;
  /** the email the identity provider matches on first sign-in; absent on the loopback dev door */
  email?: string;
  /** an external portrait URL; the monogram is the fallback */
  avatar?: string;
  role: "admin" | "member";
}

/** Preferences are the human's choices, not the app's data: per user, cached in the browser, stored by the bridge. */
export interface UserPreferences {
  scheme?: "dark" | "light" | null;
  typeScale?: "sm" | "md" | "lg";
  accentHue?: number;
  railWidth?: number;
  /** the left rail is collapsed to the avatar-only strip */
  railCollapsed?: boolean;
  panelWidth?: number;
  voiceMode?: "voice" | "transcript" | "both";
  /** read-aloud voice: a provider voice id, "system" for device voices, absent for automatic */
  speechVoiceId?: string;
  /** recognition language as BCP-47; absent follows the system language */
  speechLanguage?: string;
  selection?: { agentId: string; runtimeId: string; sessionId?: string };
  hiddenAgents?: string[];
  /** sessions pinned to the top of the rail, keyed like reads (`agent/runtime|session`) */
  pinnedSessions?: string[];
  chatHues?: Record<string, number>;
  /** per-user privacy mode: public hides sensitive sessions from every Aviary surface */
  privacyMode?: "private" | "public";
  /** per-user override of a session's sensitivity, keyed like reads (`agent/runtime|session`) */
  sessionSensitivity?: Record<string, boolean>;
  /** the rail's notes-to-self group: whether it is open, and the last note this person opened */
  notes?: { expanded?: boolean; selected?: string };
}

/**
 * How far the human has read one chat (SPEC §5.2). Every time is the harness's own stamp, never the
 * device's clock, so two windows agree and a wrong clock neither hides nor invents unread.
 */
export interface ReadMark {
  /** the newest line they saw, when a transcript was on screen */
  id?: string;
  /** that line's time; the fallback once the line has left the page */
  at?: string;
  /** the row's `updatedAt` they had seen: a chat that has not moved since is read without a transcript read */
  u?: string;
}

export type ReadMarks = Record<string, ReadMark>;

/**
 * Failed turns a person has acknowledged, per session scope (`agent/runtime|session`): the error
 * signatures they dismissed. A new failure has a new signature and alerts again; the bridge merges
 * the signatures per chat, so an older window cannot bring a dismissed alert back.
 */
export type ErrorAcks = Record<string, string[]>;

/** `/api/me`: the signed-in user, their preferences, and the deployment's control plane link. */
export interface Me {
  user: CurrentUser;
  preferences: UserPreferences;
  /** how far this person has read each chat; the bridge merges marks, it never moves one back */
  reads?: ReadMarks;
  /** failed turns this person has acknowledged; the bridge merges the signatures per chat */
  acks?: ErrorAcks;
  controlPlaneUrl?: string;
  /** how this window authenticated: the local provider, an OIDC session, or the loopback dev door */
  auth?: "better" | "oidc" | "off";
  /** passkeys are available for this deployment */
  passkeys?: boolean;
  /** social providers configured on the local identity provider */
  social?: { github?: boolean; google?: boolean };
}

/** A capability on one agent: open (read), message (send), approve (decide), manage (admin). */
export type Capability = "read" | "send" | "decide" | "admin";

export interface AdminGrant {
  agentId: string;
  caps: Capability[];
}

/** One human in the admin People page. `bound` means an IdP subject is attached. */
export interface AdminPerson {
  id: string;
  name: string;
  email?: string;
  emailVerified: boolean;
  role: "admin" | "member";
  status: "active" | "disabled";
  bound: boolean;
  /** whether this person currently has a live app/event connection (or is using the admin console) */
  online?: boolean;
  grants: AdminGrant[];
  /** when an admin last sent this person a sign-in link; the link itself is never stored here */
  invitedAt?: string;
  /** the person's portrait from their identity provider, when one is known */
  avatar?: string;
}

export interface AdminAgent {
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
}

/** `GET /api/admin/people`: the roster and the agents grants can point at. */
export interface AdminPeople {
  people: AdminPerson[];
  agents: AdminAgent[];
}

export type RuntimeStatus = "pending" | "active" | "disabled";

/** One runtime a harness reported to the control plane. */
export interface AdminRuntime {
  id: string;
  status: RuntimeStatus;
  kind: string;
  host: string;
  instance: string;
  port: number;
  rpc: number;
  profile: string;
  capabilities: string[];
  createdAt: string;
  acceptedAt?: string;
}

/** The latest onboarding link's public state; the token itself is never listed. */
export interface AdminEnrollmentState {
  status: "ready" | "used" | "expired" | "revoked";
  createdAt: string;
  expiresAt: number;
  usedAt?: string;
}

/** One agent in the admin Agents page: a deployment row or a registry row with its runtimes. */
export interface AdminAgentRow {
  id: string;
  name: string;
  hue?: number;
  /** the agent's own portrait URL from its appearance file, when it has one */
  avatar?: string;
  status: "active" | "disabled";
  source: "deployment" | "registry";
  /** True when the agent holds the tenant admin role: its token may call the administration API. */
  admin?: boolean;
  /** A deployment admin token account named by `AVIARY_ADMIN_TOKENS`; it has no runtime. */
  deploymentToken?: boolean;
  /** the directory profile, included here so disabled agents keep it too */
  profile?: AgentProfile;
  runtimes: AdminRuntime[];
  /** the latest onboarding link for this agent, when one was minted */
  enrollment?: AdminEnrollmentState;
}

export interface AdminAgents {
  agents: AdminAgentRow[];
}

/** An external operator: a scoped service account owned by this deployment, not a member or agent. */
export type OperatorScope = "bridge.read" | "agents.manage" | "fleet.manage" | "access.manage";
export type OperatorStatus = "invited" | "active" | "expired" | "revoked";

export interface AdminOperator {
  id: string;
  displayName: string;
  homeBridge?: string;
  homeAgent?: string;
  scopes: OperatorScope[];
  status: OperatorStatus;
  createdAt: string;
  createdBy: string;
  expiresAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  claimedAt?: string;
  claimExpiresAt?: string;
}

export interface AdminOperators {
  operators: AdminOperator[];
  scopes: OperatorScope[];
  defaults?: { expiryDays: number; maxExpiryDays: number };
}

export interface OperatorInvite {
  operator: AdminOperator;
  claimUrl: string;
  claimExpiresAt: string;
}

/** A one-time agent onboarding link, shown once to the admin. */
export interface EnrollmentLink {
  link: string;
  expiresAt: number;
}

/** A one-time sign-in link: emailed through SES when configured, and returned for copy fallback. */
export interface SignInLink {
  link: string;
  expiresIn: string;
  kind?: "sign-in" | "passkey";
  emailed?: boolean;
  to?: string;
  emailError?: string;
}

/** Public, directory-safe introduction of an agent. Never private memory or persona. */
export interface AgentProfile {
  id: string;
  role: string;
  introduction: string;
  skills: string[];
  expertise: string[];
  updatedAt?: string;
}

/** One directed yes/no access edge of the A2A matrix (agent or human sender). */
export interface A2ASharingCell {
  from_agent?: string;
  from_user?: string;
  to: { user?: string; agent?: string };
  basis?: string;
}

export interface A2AExternalPeer {
  id: string;
  tokenHash: string;
  enabled: boolean;
  description?: string;
}

export interface A2APolicy {
  version: 1;
  enabled: boolean;
  owner: string;
  sharingMatrix: {
    owner: string;
    never_share: string[];
    cells: A2ASharingCell[];
    review?: { proposal_allowed: boolean; recertify_days: number };
  };
  interests: Record<string, Record<string, unknown>>;
  externalPeers: A2AExternalPeer[];
}

/** One participant of a cell edit; a bare string means an agent. */
export type A2ACellParticipant = { kind: "agent" | "human"; id: string } | string;

/** One targeted cell edit: the participants plus any of access, basis and interests. */
export interface A2ACellPatch {
  from: A2ACellParticipant;
  to: A2ACellParticipant;
  access?: boolean;
  basis?: string;
  interests?: string[];
}

/** A targeted edit of the policy (`PATCH /api/admin/a2a/policy`): at least one field. */
export interface A2APolicyPatch {
  enabled?: boolean;
  neverShare?: string[];
  cell?: A2ACellPatch;
  cells?: A2ACellPatch[];
}

export interface A2AConsoleAgent {
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
  online: boolean;
  hasProfile: boolean;
  profile: AgentProfile;
  interests: Record<string, unknown>;
}

export interface A2ACellSummary {
  allowed: boolean;
  basis?: string;
}

export interface A2AMatrixCell {
  to: string;
  toKind?: "agent" | "human";
  outbound: A2ACellSummary | null;
  canMessage: boolean;
  reason?: string;
}

export interface A2AConsole {
  agents: A2AConsoleAgent[];
  policy: A2APolicy;
  matrix: { rows: Array<{ from: string; fromKind?: "agent" | "human"; cells: A2AMatrixCell[] }> };
  humans: Array<{ id: string; name?: string; avatar?: string; canMessage?: boolean }>;
}

/** What a connector must provide (SPEC.md §3.2). Fixtures implement it too, so the UI cannot tell. */
export interface Connector {
  /** The assumed signed-in user and their stored preferences; the UI hydrates before mounting. */
  getMe?(): Promise<Me>;
  /** Change the signed-in person's own display name; resolves the updated user. */
  updateMe?(patch: { name: string }): Promise<CurrentUser>;
  /** Persist the user's full preference snapshot; resolves false when the bridge refused. */
  savePreferences?(preferences: UserPreferences): Promise<boolean>;
  /** The read marks this person's other windows have recorded. */
  getReads?(): Promise<ReadMarks>;
  /**
   * Record read marks. The bridge merges them into what it holds and resolves the result: a mark
   * never moves backwards, so a window that was behind learns how far the others have read.
   */
  saveReads?(marks: ReadMarks): Promise<ReadMarks>;
  /** Failed turns this person's other windows have acknowledged. */
  getAcks?(): Promise<ErrorAcks>;
  /**
   * Acknowledge failed turns. The bridge takes the union per chat and resolves the result, so a
   * window that was behind cannot bring a dismissed alert back.
   */
  saveAcks?(acks: ErrorAcks): Promise<ErrorAcks>;
  /**
   * Replace an agent's tags (a human with the per-agent manage grant). The plugin owns the file; this
   * resolves the list it actually stored, and rejects with the harness's own reason when refused.
   */
  setAgentTags?(agentId: string, tags: string[]): Promise<string[]>;
  /**
   * Deliver a message. `steer` means "into the turn that is running", `turn` means "start one". An
   * audio note travels alongside the words when the harness accepts one (Capabilities.audioInput), and
   * files when it advertises `files` (Capabilities.files). A connector that cannot deliver resolves
   * `false` instead of pretending. On success it resolves the mode that actually took the message: a
   * steer refused because its turn had just ended may be resent as a turn, and the caller must not
   * claim it landed inside a running turn. `true` means the requested mode (no fallback happened).
   */
  sendMessage?(agentId: string, runtimeId: string, sessionId: string, text: string, mode: "turn" | "steer", audio?: OutgoingAudio, files?: OutgoingFile[], uploaded?: UploadedFile[], options?: { voice?: boolean }): Promise<boolean | "turn" | "steer">;
  /**
   * Upload one file straight to object storage through a bridge-issued ticket. Resolves the object
   * reference the message carries; a connector without object delivery leaves this absent and the
   * caller falls back to the legacy inline path.
   */
  uploadFile?(agentId: string, runtimeId: string, sessionId: string, file: OutgoingFile): Promise<UploadedFile>;
  /**
   * Stop the turn (or task) running in this session. Resolves `false` when the harness refused or has
   * no stop path; the control is only offered where `Capabilities.interrupt` says it exists.
   */
  interruptSession?(agentId: string, runtimeId: string, sessionId: string): Promise<boolean>;
  /**
   * Close or reopen a chat for Aviary's rail. This is visibility, not deletion, and it is reversible.
   * Resolves false when the harness refused (e.g. a turn is still running).
   */
  setSessionClosed?(agentId: string, runtimeId: string, sessionId: string, closed: boolean): Promise<boolean>;
  /**
   * Rename a session: Aviary's own title override, stored by the bridge over the harness's title.
   * Resolves the title the session now has — the trimmed name, or the harness's own title when the
   * field is cleared with an empty string.
   */
  renameSession?(agentId: string, runtimeId: string, sessionId: string, title: string): Promise<string>;
  /**
   * Start a new, empty session on a runtime that advertises `createSession`. Rejects when the harness
   * refused — the tree must not gain a row the harness does not have.
   */
  createSession?(agentId: string, runtimeId: string): Promise<Session>;
  listAgents(): Promise<Agent[]>;
  /** the transcript; `cursor` asks for the page older than it (paging, HARNESS-API) */
  getSession(agentId: string, runtimeId: string, sessionId: string, cursor?: string): Promise<Session>;
  /** full artifact payloads (HTML); the session detail carries artifact metadata only */
  getArtifacts?(agentId: string, runtimeId: string, sessionId: string): Promise<Artifact[]>;
  /**
   * The session rows. `since` asks only for rows whose harness activity is newer than that timestamp;
   * without it the connector returns the full list. Callers merge changed rows into their last known
   * list and periodically reconcile without `since` to see closed/deleted sessions.
   */
  listSessions(agentId: string, runtimeId: string, since?: string): Promise<Session[]>;
  /** Decide an approval. Resolves `false` when the harness refused it — the card must not vanish then. */
  decideApproval?(approvalId: string, choice: string): Promise<boolean>;
  /**
   * Self sessions (notes to self): the signed-in human as both sender and recipient, bridge-owned,
   * never a harness session. A connector without these methods (or a bridge that answers 404) has
   * no notes surface; the rail shows no notes group.
   */
  listSelfSessions?(since?: string): Promise<Session[]>;
  getSelfSession?(id: string): Promise<Session>;
  createSelfSession?(): Promise<Session>;
  /** Append one item — text, an optional voice note and/or files; returns the updated self session. */
  sendSelfMessage?(id: string, text: string, audio?: OutgoingAudio, files?: OutgoingFile[]): Promise<Session>;
  /** Full artifact payloads for a self session (the detail carries artifact metadata only). */
  getSelfArtifacts?(id: string): Promise<Artifact[]>;
  /** Close or reopen a note for Aviary's rail. Visibility, not deletion; resolves false when refused. */
  setSelfSessionClosed?(id: string, closed: boolean): Promise<boolean>;
  /** Update a note's title and/or tags; an empty title restores the derived one. */
  updateNote?(id: string, patch: NotePatch): Promise<Note>;
  deleteNote?(id: string): Promise<boolean>;
  /**
   * A2A hub threads the given agent takes part in, for its page. Admin-only at the bridge; a
   * bridge without the route (or a non-admin) resolves [] and the page shows only its sessions.
   */
  listAgentThreads?(agentId: string): Promise<HubThreadSummary[]>;
  /** One hub thread's messages and requests for the read-only view; undefined when unavailable. */
  getAgentThread?(agentId: string, threadId: string): Promise<HubThreadDetail | undefined>;
}
