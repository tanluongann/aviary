// Fixtures — the canonical states from SPEC.md §5.4 and §3.5, as data.
// The UI must be buildable and testable against these before any connector exists. Every fixture is
// deliberate: if a state is not represented here, the UI has no business rendering it.

import type { Agent, Artifact, Session, SessionItem } from "../../src/types";

// Relative to load time so the demo looks live; tests import fixtureNow so they stay deterministic.
const NOW = new Date();
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const inMin = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();

const turn = (id: string, role: SessionItem["role"], text: string, min: number, extra: Partial<SessionItem> = {}): SessionItem => ({
  id,
  role,
  text,
  at: ago(min),
  ...extra,
});

const TOOL_START: SessionItem = turn("i-tool-1", "tool", "", 50, {
  tool: { name: "bash", state: "start", summary: "disk-check /dev/sda1" },
});
const TOOL_END: SessionItem = turn("i-tool-2", "tool", "", 49, {
  tool: { name: "bash", state: "end", summary: "exit 0 · warnings 0" },
});

const htmlArtifact: Artifact = {
  id: "a-1",
  kind: "html",
  title: "Alert mix, last 7 days",
  // Sample *content*, not chrome: system colours, so it obeys the token rule and follows the iframe's
  // color-scheme instead of hardcoding a palette the app does not own.
  html: "<body style=\"margin:0;color-scheme:dark;background:Canvas;color:CanvasText\"><div style=\"font:13px sans-serif;padding:12px\">DiskSpaceLow 3 · DiskHeadroomLow 5 · SharedVolume 3</div></body>",
};
const urlArtifact: Artifact = {
  id: "a-2",
  kind: "url",
  title: "Grafana — metrics",
  url: "https://grafana.example.com/d/fleet",
};

/** The canonical pushed artifacts, for tests that open them in the content panel. */
export const pushedArtifacts = { html: htmlArtifact, url: urlArtifact };

const DEFAULT_ITEMS: SessionItem[] = [
  turn("i-1", "user", "Review your messages", 52),
  turn("i-2", "assistant", "The green line is arithmetic, not a repair: increase[6h] = 0 because nothing read the damaged blocks.", 51, {
    servedBy: { provider: "minimax", model: "MiniMax-M3.1-Flash" },
  }),
  TOOL_START,
  TOOL_END,
  turn("i-3", "user", "Can you move back to deepseek-flash?", 48),
  turn("i-4", "assistant", "Done — both rows, gate passed, live session re-pinned. This turn is served by deepseek-flash.", 47, {
    servedBy: { provider: "deepseek-official", model: "deepseek-flash" },
  }),
];

function dshSession(over: Partial<Session>): Session {
  return {
    id: "sess-0001",
    title: "Release triage and the facts-layer confusion",
    primary: false,
    acceptsTurns: true,
    origin: "session",
    status: "idle",
    model: { provider: "deepseek-official", model: "deepseek-flash" },
    context: { usedTokens: 116_307, windowTokens: 1_000_000 },
    items: DEFAULT_ITEMS,
    artifacts: [],
    approvals: [],
    createdAt: ago(300),
    asOf: ago(1),
    ...over,
    // a real row always says when the chat last moved: its newest line, or its birth when it has none
    updatedAt: over.updatedAt ?? (over.items ?? DEFAULT_ITEMS).at(-1)?.at ?? over.createdAt ?? ago(300),
  };
}

const CONSCIOUS_ITEMS: SessionItem[] = [
  turn("c-1", "user", "what are you working on?", 30),
  turn("c-2", "assistant", "Three tasks: the [storage capacity sweep](https://grafana.example.com/d/fleet) is waiting on CI, the document reindex is running, and the backup verify finished twenty minutes ago.", 29),
];

function aerieConscious(over: Partial<Session> = {}): Session {
  return {
    id: "sess-main",
    title: "the thread",
    primary: true,
    acceptsTurns: true,
    origin: "session",
    status: "idle",
    model: { provider: "anthropic", model: "claude-opus-4.6" },
    context: { usedTokens: 84_120, windowTokens: 200_000 },
    items: CONSCIOUS_ITEMS,
    artifacts: [],
    approvals: [],
    createdAt: ago(2880),
    asOf: ago(0),
    ...over,
    updatedAt: over.updatedAt ?? (over.items ?? CONSCIOUS_ITEMS).at(-1)?.at ?? over.createdAt ?? ago(2880),
  };
}

/**
 * A session whose rows are media rather than words: a voice note, a screenshot, a clip, a file and a
 * rendered payload. Kept out of the fleet lists so the tree's counts stay the counts it tests; the pane
 * can still be built against it.
 */
export const mediaSession: Session = dshSession({
  id: "sess-media",
  title: "voice notes and a screenshot",
  items: [
    turn("md-1", "user", "", 12, {
      attachments: [{ id: "md-1-0", kind: "audio", url: "/attachments/sess-media/md-1-0", mime: "audio/ogg", durationMs: 17_000, title: "voice-note.ogg" }],
    }),
    turn("md-2", "assistant", "The disk is filling from the deleted-but-open file:", 11, {
      attachments: [{ id: "md-2-0", kind: "image", url: "/attachments/sess-media/md-2-0", mime: "image/png", alt: "df output" }],
    }),
    turn("md-3", "assistant", "", 10, {
      attachments: [{ id: "md-3-0", kind: "video", url: "/attachments/sess-media/md-3-0", mime: "video/mp4", title: "walkthrough.mp4" }],
    }),
    turn("md-4", "assistant", "Full report attached.", 9, {
      attachments: [{ id: "md-4-0", kind: "file", url: "/attachments/sess-media/md-4-0", mime: "application/pdf", title: "report.pdf" }],
    }),
    turn("md-5", "assistant", "", 8, {
      attachments: [{ id: "md-5-0", kind: "ui", url: "", html: "<p>inline payload</p>", title: "payload" }],
    }),
    turn("md-6", "assistant", "The notes are attached.", 7, {
      attachments: [{ id: "md-6-0", kind: "file", url: "/attachments/sess-media/md-6-0", mime: "text/markdown", title: "notes.md" }],
    }),
    turn("md-7", "assistant", "The rendered report is attached.", 6, {
      attachments: [{ id: "md-7-0", kind: "file", url: "/attachments/sess-media/md-7-0", mime: "text/html", title: "report.html" }],
    }),
  ],
});

export const aerieMediaSession: Session = aerieConscious({
  id: "sess-voice",
  title: "voice note from the phone",
  items: [
    turn("am-1", "user", "", 5, {
      attachments: [{ id: "evt-voice-1", kind: "audio", url: "/attachments/sess-voice/evt-voice-1", mime: "audio/ogg", durationMs: 9_000 }],
    }),
    turn("am-2", "user", "what did I say about the invoice?", 4),
    turn("am-3", "assistant", "You asked whether the invoice had been paid.", 3),
  ],
});

const sessions: Record<string, Session[]> = {
  // DSH — flat, no primary: aerie's concept has no counterpart here yet (SPEC §4.2)
  "fennel/dsh-agent-host:9207": [
    dshSession({}),
    dshSession({
      id: "sess-0002",
      title: "old node failure — retire the node",
      status: "running",
      model: { provider: "deepseek-official", model: "deepseek-flash" },
      context: { usedTokens: 42_500, windowTokens: 1_000_000 },
      items: [turn("r-1", "user", "retire old-node in the yaml", 3)],
      asOf: ago(0),
    }),
  ],
  // an agent whose only session is held by another writer — the writer-held failure from 2026-12-02
  "willow/dsh-agent-host:9205": [
    dshSession({
      id: "sess-held",
      title: "image pipeline review",
      lease: { holder: "dsh-willow (pid 3739)", since: "19:10" },
      model: { provider: "zai", model: "glm-5.4" },
      context: { usedTokens: 58_100, windowTokens: 200_000 },
      items: [turn("h-1", "user", "review the deploy chain", 25)],
    }),
  ],
  // readable, not writable (SPEC §3.1 `send: false`): the plugin is down, so the log is all there is
  "maple/dsh-agent-host:9206": [
    dshSession({
      id: "sess-0004",
      title: "logrotate on the backup host",
      model: { provider: "zai", model: "glm-5.4" },
      context: { usedTokens: 9_400, windowTokens: 200_000 },
      items: [
        turn("m-1", "user", "why did logrotate skip yesterday?", 75),
        turn("m-2", "assistant", "A stale unit left over from the April image was masking the timer. It is unmasked; the next run is at 02:00.", 74),
      ],
      createdAt: ago(400),
      asOf: ago(2),
    }),
  ],
  // aerie — one conscious session plus task-shaped rows (SPEC §3.4)
  "coral/aerie-main": [
    aerieConscious({ artifacts: [htmlArtifact, urlArtifact] }),
    {
      id: "task-ci",
      title: "storage capacity sweep",
      primary: false,
      acceptsTurns: false,
      origin: "task",
      status: "waiting",
      waitingOn: { label: "CI", until: inMin(70) },
      lineage: { parentId: "sess-main" },
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: ago(40),
      asOf: ago(1),
    },
    {
      id: "task-overdue",
      title: "document reindex",
      primary: false,
      acceptsTurns: false,
      origin: "task",
      status: "waiting",
      waitingOn: { label: "approval", until: ago(4) },
      lineage: { parentId: "sess-main" },
      items: [],
      artifacts: [],
      approvals: [{ id: "ap-1", sessionId: "task-overdue", title: "Allow reindex to run?", detail: "It will consume ~40 min of CPU on the staging host.", options: ["approve", "deny"], expiresAt: inMin(30) }],
      createdAt: ago(60),
      asOf: ago(0),
    },
    {
      id: "task-done",
      title: "backup verify",
      primary: false,
      acceptsTurns: false,
      origin: "task",
      status: "done",
      lineage: { parentId: "sess-main" },
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: ago(120),
      asOf: ago(20),
    },
  ],
  // an unreachable runtime: sessions served from the last successful read, marked stale
  "hazel/dsh-agent-host:9202": [
    {
      id: "em-1",
      title: "digest at 04:30",
      primary: false,
      acceptsTurns: true,
      origin: "session",
      status: "idle",
      items: [turn("em-i1", "assistant", "Digest delivered at 04:30.", 900)],
      artifacts: [],
      approvals: [],
      createdAt: ago(1000),
      asOf: ago(1800),
    },
  ],
};

export const agents: Agent[] = [
  {
    id: "fennel",
    name: "Fennel",
    theme: { hue: 165 },
    runtimes: [
      {
        id: "dsh-agent-host:9207",
        kind: "dsh",
        host: "agent-host",
        instance: "fennel",
        endpoint: "127.0.0.1:9207",
        reachable: true,
        // answered by its plugin: it can take a message, and it can make a session
        capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll", send: true, createSession: true, interrupt: true, audioInput: false },
      },
    ],
  },
  {
    id: "willow",
    name: "Willow",
    theme: { hue: 42 },
    runtimes: [
      {
        id: "dsh-agent-host:9205",
        kind: "dsh",
        host: "agent-host",
        instance: "willow",
        endpoint: "127.0.0.1:9205",
        reachable: true,
        capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll", send: true, createSession: true, interrupt: true, audioInput: false },
      },
    ],
  },
  {
    id: "grove",
    name: "Grove",
    theme: { hue: 20 },
    runtimes: [
      {
        id: "dsh-agent-host:9203",
        kind: "dsh",
        host: "agent-host",
        instance: "grove",
        endpoint: "127.0.0.1:9203",
        reachable: true,
        capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll", send: true, createSession: true, interrupt: true, audioInput: false },
      },
    ],
  },
  {
    id: "juniper",
    name: "Juniper",
    theme: { hue: 300 },
    runtimes: [
      {
        id: "dsh-agent-host:9204",
        kind: "dsh",
        host: "agent-host",
        instance: "juniper",
        endpoint: "127.0.0.1:9204",
        reachable: true,
        capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll", send: true, createSession: true, interrupt: true, audioInput: false },
      },
    ],
  },
  {
    id: "maple",
    name: "Maple",
    theme: { hue: 190 },
    runtimes: [
      {
        id: "dsh-agent-host:9206",
        kind: "dsh",
        host: "agent-host",
        instance: "maple",
        endpoint: "127.0.0.1:9206",
        reachable: true,
        // read from its session log: the plugin that delivers messages is not answering, so nothing can
        // be sent into it and no session can be made, while everything can still be read
        implementation: "file",
        readVia: "log",
        capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll", send: false },
      },
    ],
  },
  {
    id: "coral",
    name: "Coral",
    theme: { hue: 288 },
    runtimes: [
      {
        id: "aerie-main",
        kind: "aerie",
        host: "coral (aerie-host)",
        instance: "coral",
        endpoint: "192.0.2.64:8443",
        reachable: true,
        // aerie takes a turn and nothing else: no steer write, no way to make a session
        capabilities: { sessions: true, primarySession: true, tasks: true, approvals: true, artifacts: true, modelSwitch: false, streaming: "sse", send: true, interrupt: true, audioInput: false },
      },
    ],
  },
  {
    id: "hazel",
    name: "Hazel",
    /** an agent whose avatar is deliberately not its voice: cool voice (250), warm monogram (24) */
    theme: { hue: 250, avatar: { hue: 24 } },
    runtimes: [
      {
        id: "dsh-agent-host:9202",
        kind: "dsh",
        host: "agent-host",
        instance: "hazel",
        endpoint: "127.0.0.1:9202",
        reachable: false,
        lastSeenAt: ago(30),
        // last read from her session log, which is all there is while the plugin is down
        implementation: "file",
        readVia: "log",
        capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll", send: false },
      },
    ],
  },
];

export const fixtureSessions = sessions;
export const fixtureNow = NOW;
