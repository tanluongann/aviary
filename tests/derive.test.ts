import { describe, expect, it } from "vitest";
import {
  LOCAL_LINE_LIFETIME_MS,
  agentModels,
  agentOverview,
  agentStatus,
  attentionCount,
  sessionStatusLabel,
  sessionStatusOf,
  sessionStatusTone,
  avatarHue,
  compact,
  composerState,
  contextRatio,
  currentModel,
  deriveModelHistory,
  displayTitle,
  filterAgentSessions,
  isClosedSession,
  formatAge,
  formatNext,
  formatTokens,
  formatWaitingOn,
  initialsOf,
  isStale,
  keepLocalRows,
  mergeChangedRows,
  mergeLocalItems,
  mergeSessionDetail,
  mergeTranscript,
  newestStamp,
  orderTranscript,
  needsAttention,
  pairToolCalls,
  pickSelection,
  railSessions,
  runtimeBlockReason,
  sortSessions,
  toolLine,
  turnInProgress,
  TURN_TAIL_GRACE_MS,
} from "../src/lib/derive";
import type { Agent, Capabilities, Runtime, Session, SessionItem } from "../src/types";

const NOW = new Date("2026-12-03T19:30:00+08:00");
const at = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const inMin = (min: number) => new Date(NOW.getTime() + min * 60_000).toISOString();

const item = (over: Partial<SessionItem> = {}): SessionItem => ({
  id: Math.random().toString(36).slice(2),
  role: "assistant",
  text: "x",
  at: at(10),
  ...over,
});

const session = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  title: "t",
  primary: false,
  acceptsTurns: true,
  origin: "session",
  items: [],
  artifacts: [],
  approvals: [],
  createdAt: at(60),
  asOf: at(1),
  ...over,
});

describe("model history is derived from turns, never stored", () => {
  it("is empty when no turn recorded a served model", () => {
    expect(deriveModelHistory([item(), item()])).toEqual([]);
  });

  it("records one entry when every turn used the same model", () => {
    const m = { provider: "deepseek-official", model: "deepseek-flash" };
    const h = deriveModelHistory([item({ servedBy: m, at: at(20) }), item({ servedBy: m, at: at(10) })]);
    expect(h).toHaveLength(1);
    expect(h[0].model).toEqual(m);
  });

  it("records a change when a later turn was served by another model", () => {
    const a = { provider: "minimax", model: "MiniMax-M3.1-Flash" };
    const b = { provider: "deepseek-official", model: "deepseek-flash" };
    const h = deriveModelHistory([item({ servedBy: a, at: at(30) }), item({ servedBy: b, at: at(5) })]);
    expect(h.map((e) => e.model.model)).toEqual(["MiniMax-M3.1-Flash", "deepseek-flash"]);
  });

  it("survives a switch back to an earlier model", () => {
    const a = { provider: "p", model: "a" };
    const b = { provider: "p", model: "b" };
    const h = deriveModelHistory([item({ servedBy: a }), item({ servedBy: b }), item({ servedBy: a })]);
    expect(h.map((e) => e.model.model)).toEqual(["a", "b", "a"]);
  });

  it("ignores turns with no model stamp", () => {
    const a = { provider: "p", model: "a" };
    const h = deriveModelHistory([item({ servedBy: a }), item(), item({ servedBy: a })]);
    expect(h).toHaveLength(1);
  });
});

describe("currentModel", () => {
  it("prefers the model that served the last stamped turn", () => {
    const s = session({
      model: { provider: "p", model: "declared" },
      items: [item({ servedBy: { provider: "p", model: "served" } })],
    });
    expect(currentModel(s)?.model).toBe("served");
  });

  it("falls back to the session's model when nothing was served yet", () => {
    const s = session({ model: { provider: "p", model: "declared" } });
    expect(currentModel(s)?.model).toBe("declared");
  });

  it("is undefined when neither exists", () => {
    expect(currentModel(session())).toBeUndefined();
  });
});

describe("context is tokens, and the ratio is computed at render", () => {
  it("computes a ratio", () => expect(contextRatio(50_000, 200_000)).toBeCloseTo(0.25));
  it("clamps above the window to 1", () => expect(contextRatio(300_000, 200_000)).toBe(1));
  it("clamps negative to 0", () => expect(contextRatio(-5, 100)).toBe(0));
  it("returns 0 for a zero or invalid window", () => {
    expect(contextRatio(10, 0)).toBe(0);
    expect(contextRatio(10, Number.NaN)).toBe(0);
  });

  it("formats token counts compactly", () => {
    expect(formatTokens(999)).toBe("999");
    expect(formatTokens(116_307)).toBe("116k");
    expect(formatTokens(1_000_000)).toBe("1M");
    expect(formatTokens(2_500_000)).toBe("2.5M");
  });
});

describe("sortSessions: primary pinned, then recency — never a tree", () => {
  it("puts the primary session first regardless of age", () => {
    const primary = session({ id: "p", primary: true, asOf: at(600) });
    const fresh = session({ id: "f", asOf: at(1) });
    expect(sortSessions([fresh, primary]).map((s) => s.id)).toEqual(["p", "f"]);
  });

  it("orders the rest by activity, never by the poll's asOf", () => {
    const a = session({ id: "a", updatedAt: at(30), asOf: at(0) });
    const b = session({ id: "b", updatedAt: at(5), asOf: at(30) });
    expect(sortSessions([a, b]).map((s) => s.id)).toEqual(["b", "a"]);
    // a fresh read of an old session must not move it above a recently active one
    const settled = session({ id: "settled", updatedAt: at(30), asOf: at(0) });
    const active = session({ id: "active", updatedAt: at(5), asOf: at(30) });
    expect(sortSessions([settled, active]).map((s) => s.id)).toEqual(["active", "settled"]);
  });
});

describe("railSessions: the rail is Aviary's working set", () => {
  it("keeps aviary and unsurfaced sessions, and hides feishu/other/a2a, the dream lane, closed and terminal rows", () => {
    const out = railSessions({
      "a/r": [
        session({ id: "aviary-1", surface: "aviary" }),
        session({ id: "closed-1", surface: "aviary", closed: true }),
        session({ id: "fm-1", surface: "feishu" }),
        session({ id: "sub-1", surface: "other" }),
        // agent-to-agent work and the nightly lane are read-only; the agent page shows them
        session({ id: "peer-1", surface: "a2a", acceptsTurns: false, peer: { id: "willow" } }),
        session({ id: "dream-1", surface: "dreaming", acceptsTurns: false }),
        session({ id: "aerie-1" }),
        // aerie tasks have no explicit `closed`: their terminal status is the closed signal
        session({ id: "aerie-done", status: "done" }),
        session({ id: "aerie-failed", status: "failed" }),
      ],
    });
    expect(out["a/r"].map((s) => s.id)).toEqual(["aviary-1", "aerie-1"]);
  });
});

describe("attention", () => {
  it("flags a session with a pending approval", () => {
    const s = session({ approvals: [{ id: "a", sessionId: "s1", title: "t", detail: "d", options: ["approve"] }] });
    expect(needsAttention(s, NOW)).toBe(true);
  });

  it("flags an overdue waitingOn", () => {
    expect(needsAttention(session({ waitingOn: { label: "CI", until: at(5) } }), NOW)).toBe(true);
  });

  it("flags a failed turn as needing attention", () => {
    expect(needsAttention(session({ lastError: { message: "Insufficient Balance", at: at(1) } }), NOW)).toBe(true);
  });

  it("does not flag a future waitingOn", () => {
    expect(needsAttention(session({ waitingOn: { label: "CI", until: inMin(20) } }), NOW)).toBe(false);
  });

  it("does not flag a waitingOn with no deadline", () => {
    expect(needsAttention(session({ waitingOn: { label: "a human" } }), NOW)).toBe(false);
  });

  it("counts across a list", () => {
    const list = [session({ id: "1", waitingOn: { label: "x", until: at(1) } }), session({ id: "2" }), session({ id: "3" })];
    expect(attentionCount(list, NOW)).toBe(1);
  });

  it("does not count a closed session, even when its last turn failed", () => {
    const list = [
      session({ id: "1", lastError: { message: "boom", at: at(1) } }),
      session({ id: "2", closed: true, lastError: { message: "boom", at: at(1) } }),
    ];
    expect(attentionCount(list, NOW)).toBe(1);
  });
});


describe("the agent page's derivations", () => {
  const caps: Capabilities = { sessions: true, primarySession: false, tasks: false, approvals: true, artifacts: false, modelSwitch: true, streaming: "poll" };
  const runtime = (reachable: boolean): Runtime => ({ id: "dsh-fennel", kind: "dsh", host: "agent-host", instance: "fennel", endpoint: ":9207", reachable, capabilities: caps });
  const agent = (reachable = true): Agent => ({ id: "fennel", name: "Fennel", runtimes: [runtime(reachable)] });

  it("calls a terminal state closed, and an idle conversation open", () => {
    expect(isClosedSession(session({ status: "done" }))).toBe(true);
    expect(isClosedSession(session({ status: "cancelled" }))).toBe(true);
    expect(isClosedSession(session({ status: "failed" }))).toBe(true);
    expect(isClosedSession(session({ status: "idle" }))).toBe(false);
    expect(isClosedSession(session({ status: "running" }))).toBe(false);
    expect(isClosedSession(session({}))).toBe(false);
    expect(isClosedSession(session({ status: "idle", closed: true }))).toBe(true);
  });

  it("lists the models the sessions report, most-used first", () => {
    const a = { provider: "zai", model: "glm-5.4" };
    const b = { provider: "deepseek-official", model: "deepseek-flash" };
    const models = agentModels([
      session({ id: "1", model: a }),
      session({ id: "2", model: a }),
      session({ id: "3", model: b }),
      session({ id: "4" }),
    ]);
    expect(models).toEqual([
      { model: a, count: 2 },
      { model: b, count: 1 },
    ]);
  });

  it("computes reachability, running, attention, open/closed and the last activity", () => {
    const list = [
      session({ id: "1", status: "running", updatedAt: at(2), asOf: at(1) }),
      session({ id: "2", status: "idle", approvals: [{ id: "x", sessionId: "2", title: "t", detail: "d", options: ["ok"] }], updatedAt: at(30), asOf: at(1) }),
      session({ id: "3", status: "done", updatedAt: at(90), asOf: at(1) }),
    ];
    expect(agentOverview(agent(), list, NOW)).toEqual({
      online: true,
      running: 1,
      focusing: 0,
      working: 0,
      attention: 1,
      open: 2,
      closed: 1,
      lastActive: "2m ago",
    });
    expect(agentOverview(agent(false), list, NOW).online).toBe(false);
  });

  it("says thinking when a session has a turn in progress", () => {
    expect(sessionStatusLabel("running")).toBe("thinking");
    expect(sessionStatusLabel("Running")).toBe("thinking");
    expect(sessionStatusLabel("idle")).toBe("idle");
    expect(sessionStatusLabel("needs_input")).toBe("needs_input");
    expect(sessionStatusLabel(undefined)).toBe("");
  });

  it("maps a harness status into the shared tone vocabulary", () => {
    expect(sessionStatusTone("running")).toBe("is-running");
    expect(sessionStatusTone("failed")).toBe("is-offline");
    expect(sessionStatusTone("needs_input")).toBe("is-attention");
    expect(sessionStatusTone("done")).toBe("is-done");
    expect(sessionStatusTone("idle")).toBe("is-idle");
    expect(sessionStatusTone(undefined)).toBe("is-idle");
  });

  it("names the computed state: reachability, then a running turn, then a waiting decision", () => {
    const running = [session({ id: "r", status: "running" })];
    const waiting = [
      session({
        id: "w",
        status: "idle",
        approvals: [{ id: "x", sessionId: "w", title: "t", detail: "d", options: ["ok"] }],
      }),
    ];
    expect(agentStatus(agent(), running, NOW)).toEqual({ label: "thinking", tone: "is-running" });
    expect(agentStatus(agent(), waiting, NOW)).toEqual({ label: "needs attention", tone: "is-attention" });
    expect(agentStatus(agent(), [session({ id: "i" })], NOW)).toEqual({ label: "idle", tone: "is-idle" });
    expect(agentStatus(agent(false), running, NOW)).toEqual({ label: "unreachable", tone: "is-offline" });
    // an active turn outranks a decision that can wait for it
    expect(agentStatus(agent(), [...running, ...waiting], NOW).label).toBe("thinking");
  });

  it("says working while a background task is still running", () => {
    const task = { id: "t1", label: "render", state: "active" as const, at: at(10), updatedAt: at(1) };
    const busy = [session({ id: "w", status: "idle", progress: [task] })];
    expect(sessionStatusOf(busy[0], NOW)).toEqual({ label: "working", tone: "is-working" });
    expect(agentStatus(agent(), busy, NOW)).toEqual({ label: "working", tone: "is-working" });
    expect(agentOverview(agent(), busy, NOW).working).toBe(1);
    // a turn outranks the task it started, and a finished task leaves the session idle again
    expect(sessionStatusOf(session({ status: "running", progress: [task] }), NOW).label).toBe("thinking");
    expect(sessionStatusOf(session({ status: "idle", progress: [{ ...task, state: "done" }] }), NOW).label).toBe("idle");
    // a failure is more important than the job still running behind it
    expect(sessionStatusOf(session({ status: "failed", progress: [task] }), NOW).label).toBe("failed");
    // a decision that waits outranks a passive background job on the agent row
    const waiting = [
      session({
        id: "w2",
        status: "idle",
        approvals: [{ id: "x", sessionId: "w2", title: "t", detail: "d", options: ["ok"] }],
      }),
    ];
    expect(agentStatus(agent(), [...busy, ...waiting], NOW).label).toBe("needs attention");
  });

  it("says focusing while the client is still handing the line to the bridge", () => {
    const sending = [session({ id: "f", status: "idle", focusing: true }), session({ id: "g", status: "idle" })];
    expect(sessionStatusOf(sending[0], NOW)).toEqual({ label: "focusing", tone: "is-focusing" });
    expect(agentStatus(agent(), sending, NOW)).toEqual({ label: "focusing", tone: "is-focusing" });
    expect(agentOverview(agent(), sending, NOW).focusing).toBe(1);
    // the client's hand-over never claims the harness is thinking: the tail user line does not start
    // the grace while the POST is unacknowledged
    expect(turnInProgress({ ...sending[0], items: [{ id: "local-1", role: "user", text: "hi", at: NOW.toISOString() }] }, NOW)).toBe(false);
    // the earliest work phase wins across sessions: focusing > thinking > waiting > working
    expect(agentStatus(agent(), [session({ id: "r", status: "running" }), ...sending], NOW).label).toBe("focusing");
    const waiting = session({
      id: "w",
      status: "idle",
      approvals: [{ id: "x", sessionId: "w", title: "t", detail: "d", options: ["ok"] }],
    });
    expect(agentStatus(agent(), [...sending, waiting], NOW).label).toBe("focusing");
    const task = { id: "t1", label: "render", state: "active" as const, at: at(10), updatedAt: at(1) };
    const working = session({ id: "job", status: "idle", progress: [task] });
    expect(agentStatus(agent(), [...sending, working], NOW).label).toBe("focusing");
    // without a hand-over: a running turn outranks the waiting decision, which outranks the task
    expect(agentStatus(agent(), [session({ id: "r2", status: "running" }), waiting], NOW).label).toBe("thinking");
    expect(agentStatus(agent(), [waiting, working], NOW).label).toBe("needs attention");
    expect(agentStatus(agent(), [session({ id: "r3", status: "running" }), working], NOW).label).toBe("thinking");
    expect(agentStatus(agent(), [working], NOW).label).toBe("working");
  });

  it("does not mistake an optimistic message for a running turn", () => {
    const optimistic = item({ id: "local-1", role: "user", at: NOW.toISOString() });
    const confirmed = item({ id: "harness-1", role: "user", at: NOW.toISOString() });
    expect(sessionStatusOf(session({ status: "idle", items: [optimistic] }), NOW).label).toBe("idle");
    expect(sessionStatusOf(session({ status: "idle", items: [confirmed, optimistic] }), NOW).label).toBe("thinking");
  });

  it("uses the freshest status and progress without replacing the transcript with a list projection", () => {
    const task = { id: "t1", label: "render", state: "active" as const, at: at(10), updatedAt: at(2) };
    const detail = session({ asOf: at(2), status: "running", progress: [task], items: [item()] });
    const row = session({ asOf: at(1), status: "idle", progress: [] });
    const merged = mergeSessionDetail(row, detail);
    expect(sessionStatusOf(merged, NOW).label).toBe("idle");
    expect(merged.items).toEqual(detail.items);
    expect(sessionStatusOf(mergeSessionDetail(row, { ...detail, asOf: at(0), status: "idle" }), NOW).label).toBe("working");
  });

  it("takes metadata from the newer observation and clears a failure the newer read does not carry", () => {
    const failure = { message: "boom", at: at(5) };
    const detail = session({ asOf: at(1), title: "new title", status: "idle" });
    const row = session({ asOf: at(5), title: "old title", status: "running", lastError: failure });
    const merged = mergeSessionDetail(row, detail);
    expect(merged.title).toBe("new title");
    expect(merged.status).toBe("idle");
    expect(merged.lastError).toBeUndefined();
  });

  it("hides closed sessions unless asked, and searches title, state and model", () => {
    const a = { provider: "zai", model: "glm-5.4" };
    const list = [
      session({ id: "1", title: "Release triage", status: "idle", model: a }),
      session({ id: "2", title: "old task", status: "done" }),
    ];
    expect(filterAgentSessions(list, "", false).map((s) => s.id)).toEqual(["1"]);
    expect(filterAgentSessions(list, "", true).map((s) => s.id)).toEqual(["1", "2"]);
    expect(filterAgentSessions(list, "old", false).map((s) => s.id)).toEqual([]);
    expect(filterAgentSessions(list, "old", true).map((s) => s.id)).toEqual(["2"]);
    expect(filterAgentSessions(list, "glm-5.4", false).map((s) => s.id)).toEqual(["1"]);
    expect(filterAgentSessions(list, "idle", false).map((s) => s.id)).toEqual(["1"]);
  });

  it("filters to open sessions needing attention, including internal ones", () => {
    const failed = (id: string, over: Partial<Session> = {}) =>
      session({ id, title: id, lastError: { message: "boom", at: at(1) }, ...over });
    const list = [
      failed("open"),
      failed("closed", { closed: true }),
      failed("internal", { surface: "other" }),
      session({ id: "calm", title: "calm" }),
    ];
    expect(filterAgentSessions(list, "", false, false, true, NOW).map((s) => s.id)).toEqual(["open", "internal"]);
    expect(filterAgentSessions(list, "", false, false, false, NOW).map((s) => s.id)).toEqual(["open", "calm"]);
  });
});

describe("formatWaitingOn", () => {
  it("is null when there is nothing to wait for", () => expect(formatWaitingOn(undefined, NOW)).toBeNull());

  it("shows the label alone when there is no deadline", () => {
    expect(formatWaitingOn({ label: "a human" }, NOW)).toEqual({ text: "a human", overdue: false });
  });

  it("shows the deadline time when it is in the future", () => {
    const r = formatWaitingOn({ label: "CI", until: inMin(60) }, NOW)!;
    expect(r.overdue).toBe(false);
    expect(r.text).toMatch(/^CI · \d{2}:\d{2}$/);
  });

  it("says overdue when the deadline has passed", () => {
    const r = formatWaitingOn({ label: "approval", until: at(4) }, NOW)!;
    expect(r.overdue).toBe(true);
    expect(r.text).toBe("approval · overdue by 4m");
  });

  it("falls back to the label for an invalid deadline", () => {
    expect(formatWaitingOn({ label: "CI", until: "not-a-date" }, NOW)).toEqual({
      text: "CI",
      overdue: false,
    });
  });
});

describe("freshness", () => {
  it("is not stale under 60 s", () => expect(isStale(new Date(NOW.getTime() - 30_000).toISOString(), NOW)).toBe(false));
  it("is stale past 60 s", () => expect(isStale(new Date(NOW.getTime() - 61_000).toISOString(), NOW)).toBe(true));
  it("honours a custom threshold", () => expect(isStale(at(2), NOW, 30)).toBe(true));
  it("treats malformed timestamps as stale and formats no age", () => {
    expect(isStale("not-a-date", NOW)).toBe(true);
    expect(formatAge("not-a-date", NOW)).toBe("");
  });

  it("formats ages", () => {
    expect(formatAge(new Date(NOW.getTime() - 30_000).toISOString(), NOW)).toBe("30s ago");
    expect(formatAge(at(5), NOW)).toBe("5m ago");
    expect(formatAge(at(180), NOW)).toBe("3h ago");
    expect(formatAge(at(60 * 24), NOW)).toBe("1d ago");
    expect(formatAge(at(60 * 39), NOW)).toBe("2d ago");
    expect(formatAge(at(60 * 112), NOW)).toBe("5d ago");
    expect(formatAge(at(60 * 24 * 9), NOW)).toBe("1w ago");
    expect(formatAge(at(60 * 24 * 45), NOW)).toBe("2mo ago");
    expect(formatAge(at(60 * 24 * 400), NOW)).toBe("1y ago");
  });

  it("formats the wait until a schedule's next run", () => {
    expect(formatNext(undefined, NOW)).toBe("");
    expect(formatNext("not-a-date", NOW)).toBe("");
    expect(formatNext(at(1), NOW)).toBe("due");
    expect(formatNext(new Date(NOW.getTime() + 30_000).toISOString(), NOW)).toBe("in 30s");
    expect(formatNext(inMin(5), NOW)).toBe("in 5m");
    expect(formatNext(inMin(180), NOW)).toBe("in 3h");
    expect(formatNext(inMin(60 * 24), NOW)).toBe("in 1d");
    expect(formatNext(inMin(60 * 24 * 9), NOW)).toBe("in 1w");
  });
});

describe("toolLine", () => {
  it("marks a started tool as running", () => expect(toolLine(item({ tool: { name: "bash", state: "start" } }))).toBe("bash · running"));
  it("marks a finished tool as done with its summary", () =>
    expect(toolLine(item({ tool: { name: "bash", state: "end", summary: "exit 0" } }))).toBe("bash · done — exit 0"));
});

describe("pairToolCalls — a command opens to its own result", () => {
  const tool = (id: string, state: "start" | "end", text = "") =>
    item({ id, role: "tool", text, tool: { name: state === "start" ? "bash" : "result", state, summary: state === "end" ? "exit 0" : "run" } });

  it("pairs a call with the result that follows it", () => {
    const call = tool("tc-1", "start");
    const result = tool("tr-2", "end", "output");
    const entries = pairToolCalls([call, result]);
    expect(entries).toHaveLength(1);
    expect(entries[0].call).toBe(call);
    expect(entries[0].result).toBe(result);
  });

  it("pairs a run first-in, first-out", () => {
    const one = tool("tc-1", "start");
    const two = tool("tc-2", "start");
    const first = tool("tr-1", "end", "one");
    const second = tool("tr-2", "end", "two");
    const entries = pairToolCalls([one, two, first, second]);
    expect(entries.map((entry) => [entry.call.id, entry.result?.id])).toEqual([
      ["tc-1", "tr-1"],
      ["tc-2", "tr-2"],
    ]);
  });

  it("keeps a result with no call as its own row", () => {
    const orphan = tool("tr-9", "end", "output");
    const entries = pairToolCalls([orphan]);
    expect(entries[0].call).toBe(orphan);
    expect(entries[0].result).toBeUndefined();
  });

  it("keeps a call with no result — it is still running", () => {
    const call = tool("tc-9", "start");
    const entries = pairToolCalls([call]);
    expect(entries[0].call).toBe(call);
    expect(entries[0].result).toBeUndefined();
  });
});

describe("turnInProgress — the transcript's tail keeps the work visible", () => {
  const recent = (role: SessionItem["role"], extra: Partial<SessionItem> = {}) =>
    item({ role, text: "", at: new Date(NOW.getTime() - 1_000).toISOString(), ...extra });

  it("a running harness is working", () => expect(turnInProgress(session({ status: "running" }))).toBe(true));

  it("a recent user line is still being answered", () => {
    expect(turnInProgress(session({ status: "idle", items: [recent("user")] }), NOW)).toBe(true);
  });

  it("a recent tool row is still being answered", () => {
    const tool = recent("tool", { tool: { name: "bash", state: "start" } });
    expect(turnInProgress(session({ status: "idle", items: [tool] }), NOW)).toBe(true);
  });

  it("a future harness timestamp is clock skew, not a recent tail", () => {
    const future = item({ role: "user", text: "", at: new Date(NOW.getTime() + 1_000).toISOString() });
    expect(turnInProgress(session({ status: "idle", items: [future] }), NOW)).toBe(false);
  });

  it("an assistant tail means the answer is here", () => {
    expect(turnInProgress(session({ status: "idle", items: [recent("assistant")] }), NOW)).toBe(false);
  });

  it("an old tool tail is not a turn in progress", () => {
    const old = item({
      role: "tool",
      text: "",
      at: new Date(NOW.getTime() - TURN_TAIL_GRACE_MS - 1).toISOString(),
      tool: { name: "bash", state: "end" },
    });
    expect(turnInProgress(session({ status: "idle", items: [old] }), NOW)).toBe(false);
  });

  it("a failed or waiting session keeps its own word", () => {
    const line = recent("user");
    expect(turnInProgress(session({ status: "failed", items: [line] }), NOW)).toBe(false);
    expect(turnInProgress(session({ status: "waiting", items: [line] }), NOW)).toBe(false);
  });

  it("a refused line was never a turn", () => {
    expect(turnInProgress(session({ status: "idle", items: [recent("user", { undelivered: true })] }), NOW)).toBe(false);
  });
});

describe("composerState: the composer exists only when it can work", () => {
  it("is enabled for an idle session that accepts turns", () => expect(composerState(session()).enabled).toBe(true));

  it("refuses a task-shaped session with a reason that explains it", () => {
    const st = composerState(session({ origin: "task", acceptsTurns: false }));
    expect(st.enabled).toBe(false);
    expect(st.reason).toContain("task");
  });

  it("refuses a Feishu-bound session, naming the surface that owns it", () => {
    const st = composerState(session({ acceptsTurns: false, surface: "feishu" }));
    expect(st.enabled).toBe(false);
    expect(st.reason).toContain("Feishu");
  });

  it("refuses another surface's session as read-only", () => {
    const st = composerState(session({ acceptsTurns: false, surface: "other" }));
    expect(st.enabled).toBe(false);
    expect(st.reason).toContain("not started in Aviary");
  });

  it("refuses the dreaming lane, which reports rather than takes messages", () => {
    const st = composerState(session({ acceptsTurns: false, surface: "dreaming" }));
    expect(st.enabled).toBe(false);
    expect(st.reason).toContain("dream lane");
  });

  it("refuses an agent-to-agent session", () => {
    const st = composerState(session({ acceptsTurns: false, surface: "a2a", peer: { id: "willow" } }));
    expect(st.enabled).toBe(false);
    expect(st.reason).toContain("agent-to-agent");
  });

  it("refuses a session whose write handle is held", () => {
    const st = composerState(session({ lease: { holder: "dsh-willow", since: "19:10" } }));
    expect(st.enabled).toBe(false);
    expect(st.reason).toContain("dsh-willow");
  });

  it("stays open while a turn is running: what you type then is a steer", () => {
    expect(composerState(session({ status: "running" })).enabled).toBe(true);
  });
});

describe("avatar identity: monogram from the name, hue from the id", () => {
  it("takes one letter for a single-word agent and two for a compound name", () => {
    expect(initialsOf("Fennel")).toBe("F");
    expect(initialsOf("coral")).toBe("C");
    expect(initialsOf("Ada Lovelace")).toBe("AL");
    expect(initialsOf("  Ada   King  Lovelace ")).toBe("AL");
  });

  it("falls back to a visible placeholder rather than an empty circle", () => {
    expect(initialsOf("")).toBe("?");
    expect(initialsOf("   ")).toBe("?");
  });

  it("keeps a hue through a rename and always lands on the palette", () => {
    expect(avatarHue("coral")).toBe(avatarHue("coral"));
    for (const id of ["fennel", "willow", "coral", "hazel"]) {
      const hue = avatarHue(id);
      expect(hue).toBeGreaterThanOrEqual(0);
      expect(hue).toBeLessThan(360);
      expect(hue % 15).toBe(0);
    }
    // the whole fleet must be distinguishable, not just "not all the same"
    const fleet = ["coral", "grove", "hazel", "juniper", "willow", "maple", "fennel", "diana", "demo", "grace"];
    expect(new Set(fleet.map(avatarHue)).size).toBe(fleet.length);
  });
});

describe("mergeLocalItems: what this page sent, against what the harness shows", () => {
  const T0 = NOW.getTime();
  const atSec = (sec: number) => new Date(T0 + sec * 1000).toISOString();
  const harnessLine = (text: string, at = atSec(0)) => item({ id: "u-9", role: "user", text, at });
  const local = (id: string, text: string, over: Partial<SessionItem> = {}) =>
    item({ id: `local-${id}`, role: "user", text, at: atSec(0), ...over });
  const texts = (items: SessionItem[]) => items.map((i) => i.text);

  it("hands back the harness's transcript untouched when nothing was sent from here", () => {
    const fetched = [item()];
    expect(mergeLocalItems(fetched, [], NOW)).toBe(fetched);
  });

  it("keeps a delivered line the harness has not shown yet, after the transcript", () => {
    const out = mergeLocalItems([item({ text: "answer" })], [local("1", "hello")], NOW);
    expect(texts(out)).toEqual(["answer", "hello"]);
    expect(out[1].id).toBe("local-1");
  });

  it("drops the local copy once the harness shows the same words near the same time", () => {
    const fetched = [harnessLine("hello"), item({ id: "a-1", text: "answer" })];
    const out = mergeLocalItems(fetched, [local("1", "hello")], NOW);
    // the harness's line is where it belongs in the transcript; the local one is gone
    expect(out).toEqual(fetched);
  });

  it("matches one to one, so two sends of the same words are not settled by one line", () => {
    const fetched = [harnessLine("again")];
    const out = mergeLocalItems(fetched, [local("1", "again"), local("2", "again")], NOW);
    expect(texts(out)).toEqual(["again", "again"]);
  });

  it("keeps a refused line for good, even when the same words come back", () => {
    // the harness never took it; a later line with the same words is a different send
    const fetched = [harnessLine("try again")];
    const out = mergeLocalItems(fetched, [local("1", "try again", { undelivered: true }), local("2", "try again")], NOW);
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ id: "local-1", undelivered: true });
  });

  it("clears a refused line once the harness shows it accepted the message after all", () => {
    // a cold-session send can outlive the client timeout, then land a few seconds later
    const fetched = [harnessLine("late reply", atSec(20))];
    const out = mergeLocalItems(fetched, [local("1", "late reply", { undelivered: true })], new Date(T0 + 30_000));
    expect(out).toEqual(fetched);
  });

  it("does not clear a refused line with a same-words message sent before it", () => {
    const fetched = [harnessLine("hello", atSec(-60))];
    const out = mergeLocalItems(fetched, [local("1", "hello", { undelivered: true })], new Date(T0 + 30_000));
    expect(out).toHaveLength(2);
    expect(out[1]).toMatchObject({ id: "local-1", undelivered: true });
  });

  it("lets a delivered line go once it is clear the harness is not going to show it", () => {
    const fetched = [item({ text: "answer" })];
    const soon = new Date(T0 + LOCAL_LINE_LIFETIME_MS - 1000);
    const late = new Date(T0 + LOCAL_LINE_LIFETIME_MS);
    expect(mergeLocalItems(fetched, [local("1", "hello")], soon)).toHaveLength(2);
    expect(mergeLocalItems(fetched, [local("1", "hello")], late)).toEqual(fetched);
  });

  it("is not fooled by another role, other words, or the same words at another time", () => {
    const fetched = [item({ id: "a-1", role: "assistant", text: "hello" }), harnessLine("hello!", atSec(0)), harnessLine("hello", atSec(300))];
    const out = mergeLocalItems(fetched, [local("1", "hello")], NOW);
    expect(out).toHaveLength(4);
  });

  it("matches on trimmed words, because the harness trims what it stores", () => {
    const fetched = [harnessLine("hello")];
    expect(mergeLocalItems(fetched, [local("1", "  hello\n")], NOW)).toEqual(fetched);
  });

  it("reconciles a voice-only line by its media, because it has no words to match", () => {
    const attachment = { id: "local-audio", kind: "audio" as const, url: "blob:voice", mime: "audio/ogg" };
    const shown = item({
      id: "u-7",
      role: "user",
      text: "",
      at: atSec(1),
      attachments: [{ id: "7-0", kind: "audio", url: "/attachments/s/7-0", mime: "audio/ogg" }],
    });
    const out = mergeLocalItems([shown], [local("voice", "", { at: atSec(0), attachments: [attachment] })], NOW);
    expect(out).toEqual([shown]);
  });

  it("reconciles a voice line whose uploaded mime was normalised to octet-stream, by file name", () => {
    const shown = item({
      id: "u-8",
      role: "user",
      text: "",
      at: atSec(1),
      attachments: [
        {
          id: "8-0",
          kind: "file",
          url: "/attachments/s/8-0",
          title: "voice-note-1797774475711.webm",
          mime: "application/octet-stream",
        },
      ],
    });
    const optimistic = local("voice", "", {
      at: atSec(0),
      attachments: [
        {
          id: "local-file",
          kind: "audio",
          url: "blob:voice",
          title: "voice-note-1797774475711.webm",
          mime: "audio/webm",
        },
      ],
    });
    expect(mergeLocalItems([shown], [optimistic], NOW)).toEqual([shown]);
  });

  it("does not settle a voice-only line on an ordinary empty row", () => {
    const fetched = [harnessLine("", atSec(0))];
    const out = mergeLocalItems(
      fetched,
      [local("voice", "", { at: atSec(0), attachments: [{ id: "a", kind: "audio", url: "blob:x" }] })],
      NOW,
    );
    expect(out).toHaveLength(2);
  });

  it("matches one voice line per fetched media row", () => {
    const shown = [
      item({ id: "u-1", role: "user", text: "", at: atSec(0), attachments: [{ id: "h-1", kind: "audio", url: "/a" }] }),
      item({ id: "u-2", role: "user", text: "", at: atSec(1), attachments: [{ id: "h-2", kind: "audio", url: "/b" }] }),
    ];
    const locals = [
      local("1", "", { at: atSec(0), attachments: [{ id: "l-1", kind: "audio", url: "blob:a" }] }),
      local("2", "", { at: atSec(1), attachments: [{ id: "l-2", kind: "audio", url: "blob:b" }] }),
    ];
    expect(mergeLocalItems(shown, locals, NOW)).toEqual(shown);
  });

  it("waits the full outbox lifetime for a line with media whose files the harness downloads slowly", () => {
    const shown = item({
      id: "u-9",
      role: "user",
      text: "look",
      at: atSec(180),
      attachments: [{ id: "9-0", kind: "image", url: "/attachments/s/9-0", mime: "image/png", title: "photo.png" }],
    });
    const optimistic = local("photo", "look", {
      at: atSec(0),
      attachments: [{ id: "local-file", kind: "image", url: "blob:photo", mime: "image/png", title: "photo.png" }],
    });
    // 3 minutes later: outside the 2-minute text window, still within the 10-minute outbox window.
    expect(mergeLocalItems([shown], [optimistic], new Date(T0 + 200_000))).toEqual([shown]);
  });

  it("does not reconcile voice and image uploads as the same media line", () => {
    const fetched = [
      item({ id: "image", role: "user", text: "", at: atSec(0), attachments: [{ id: "remote", kind: "image", url: "/image" }] }),
    ];
    const optimistic = local("voice", "", {
      at: atSec(0),
      attachments: [{ id: "local-audio", kind: "audio", url: "blob:voice" }],
    });
    expect(mergeLocalItems(fetched, [optimistic], NOW)).toEqual([...fetched, optimistic]);
  });
});

describe("mergeTranscript: a page read later never takes back what is shown", () => {
  const line = (id: string, text: string): SessionItem => ({ id, role: "assistant", text, at: NOW.toISOString() });

  it("puts an older page in front of the page on screen", () => {
    const out = mergeTranscript([line("a-1", "first")], [line("a-5", "now")]);
    expect(out.map((i) => i.text)).toEqual(["first", "now"]);
  });

  it("does not show a line twice when pages overlap at the boundary", () => {
    const out = mergeTranscript([line("a-1", "one"), line("a-2", "two")], [line("a-2", "two"), line("a-3", "three")]);
    expect(out.map((i) => i.id)).toEqual(["a-1", "a-2", "a-3"]);
  });

  it("lets the fresher copy win, so a tool that finished shows its result", () => {
    const started = { id: "tc-1", role: "tool" as const, text: "", at: NOW.toISOString(), tool: { name: "bash", state: "start" as const, summary: "disk-check" } };
    const ended = { ...started, tool: { name: "bash", state: "end" as const, summary: "exit 0" } };
    const out = mergeTranscript([started], [ended]);
    expect(out).toEqual([ended]);
  });

  it("is a no-op when one side is empty", () => {
    const page = [line("a-1", "one")];
    expect(mergeTranscript([], page)).toBe(page);
    expect(mergeTranscript(page, [])).toBe(page);
  });

  it("orders older unseen lines from a fresh page by time instead of appending them after newer lines", () => {
    const at = (second: number) => new Date(Date.parse(NOW.toISOString()) + second * 1000).toISOString();
    const onScreen = [
      { id: "a-20", role: "assistant" as const, text: "newer", at: at(20) },
      { id: "a-30", role: "assistant" as const, text: "newest", at: at(30) },
    ];
    const fresh = [
      { id: "a-5", role: "assistant" as const, text: "oldest unseen", at: at(5) },
      { id: "a-20", role: "assistant" as const, text: "newer", at: at(20) },
      { id: "a-25", role: "user" as const, text: "middle unseen", at: at(25) },
      { id: "a-30", role: "assistant" as const, text: "newest", at: at(30) },
    ];
    expect(mergeTranscript(onScreen, fresh).map((item) => item.id)).toEqual(["a-5", "a-20", "a-25", "a-30"]);
  });

  it("orders an already-corrupted list and keeps equal timestamps in arrival order", () => {
    const at = (second: number) => new Date(Date.parse(NOW.toISOString()) + second * 1000).toISOString();
    const later = [
      { id: "a-30", role: "assistant" as const, text: "newest", at: at(30) },
      { id: "a-5", role: "assistant" as const, text: "oldest", at: at(5) },
      { id: "a-6", role: "user" as const, text: "same time first", at: at(6) },
      { id: "a-7", role: "assistant" as const, text: "same time second", at: at(6) },
    ];
    expect(orderTranscript(later).map((item) => item.id)).toEqual(["a-5", "a-6", "a-7", "a-30"]);
  });
});

describe("a title is never invented", () => {
  it("says a session is untitled until the harness names it", () => {
    expect(displayTitle("Release triage")).toBe("Release triage");
    expect(displayTitle("")).toBe("(untitled session)");
    expect(displayTitle("   ")).toBe("(untitled session)");
    expect(displayTitle(undefined)).toBe("(untitled session)");
  });
});

describe("runtimeBlockReason: why the field is off, in the harness's own terms", () => {
  const runtime = (over: Partial<Runtime>): Runtime => ({
    id: "dsh-fennel",
    kind: "dsh",
    host: "agent-host",
    instance: "fennel",
    endpoint: ":9207",
    reachable: true,
    capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: false, streaming: "poll" },
    ...over,
  });

  it("is silent when the harness can be written to — and when it never said it cannot", () => {
    expect(runtimeBlockReason(runtime({}))).toBeUndefined();
    expect(runtimeBlockReason(runtime({ capabilities: { ...runtime({}).capabilities, send: true } }))).toBeUndefined();
    expect(runtimeBlockReason(undefined)).toBeUndefined();
  });

  it("names the harness and the host when it is unreachable", () => {
    expect(runtimeBlockReason(runtime({ reachable: false }))).toBe("dsh on agent-host is unreachable — nothing here is live");
  });

  it("says a runtime that can only be read cannot be sent to", () => {
    const caps = { ...runtime({}).capabilities, send: false };
    const reason = runtimeBlockReason(runtime({ implementation: "file", capabilities: caps }));
    expect(reason).toBe("dsh on agent-host is read-only from here — nothing can be sent");
    // unreachable outranks it: nothing is live there, not even the reading
    expect(runtimeBlockReason(runtime({ reachable: false, capabilities: caps }))).toContain("unreachable");
  });
});

describe("rows: what a refreshed list may not take away", () => {
  it("drops the undefined keys of a sparse row, so it cannot blank a fuller one", () => {
    expect(compact({ id: "s", title: undefined, status: "idle" })).toEqual({ id: "s", status: "idle" });
  });

  it("keeps a session this page made in front of a list that has not caught up", () => {
    const mine = session({ id: "new-1", asOf: at(0) });
    const listed = [session({ id: "old-1" }), session({ id: "new-1", title: "named now" })];
    // not listed yet: the local row stays
    const out = keepLocalRows([mine, listed[0]], [listed[0]], new Set(["new-1"]));
    expect(out.map((s) => s.id)).toEqual(["new-1", "old-1"]);
    // listed: the connector's row wins, and nothing is doubled
    expect(keepLocalRows([mine, listed[0]], listed, new Set(["new-1"]))).toEqual(listed);
  });

  it("hands the list straight through when nothing on the page is local", () => {
    const next = [session({ id: "old-1" })];
    expect(keepLocalRows([], next, new Set())).toBe(next);
  });
});

describe("pickSelection: what the window reopens on", () => {
  const caps: Capabilities = { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: false, streaming: "poll" };
  const runtime = (id: string): Runtime => ({ id, kind: "dsh", host: "h", instance: "x", endpoint: ":1", reachable: true, capabilities: caps });
  const fleet: Agent[] = [
    { id: "fennel", name: "Fennel", runtimes: [runtime("dsh-1")] },
    { id: "coral", name: "Coral", runtimes: [runtime("aerie-1")] },
  ];
  const rows = {
    "fennel/dsh-1": [session({ id: "newer", asOf: at(0) }), session({ id: "older", asOf: at(30) })],
    "coral/aerie-1": [session({ id: "task", origin: "task", acceptsTurns: false, asOf: at(0) }), session({ id: "main", primary: true, asOf: at(60) })],
  };

  it("returns the remembered session when it is still there", () => {
    expect(pickSelection(fleet, rows, { agentId: "fennel", runtimeId: "dsh-1", sessionId: "older" })).toEqual({
      agentId: "fennel",
      runtimeId: "dsh-1",
      sessionId: "older",
    });
  });

  it("opens the remembered agent's first session when the remembered one is gone", () => {
    // coral's primary is pinned first by sortSessions, so that is the row the window opens
    expect(pickSelection(fleet, rows, { agentId: "coral", runtimeId: "aerie-1", sessionId: "deleted" })).toEqual({
      agentId: "coral",
      runtimeId: "aerie-1",
      sessionId: "main",
    });
  });

  it("falls back to the agent's first runtime when the remembered runtime is gone", () => {
    expect(pickSelection(fleet, rows, { agentId: "fennel", runtimeId: "dsh-old", sessionId: "newer" })).toMatchObject({
      agentId: "fennel",
      runtimeId: "dsh-1",
      sessionId: "newer",
    });
  });

  it("returns nothing when the remembered agent is not in the fleet", () => {
    // the caller opens the first agent as it did before; a retired agent must not strand the window
    expect(pickSelection(fleet, rows, { agentId: "dusk", runtimeId: "oc-1", sessionId: "oc-1" })).toBeUndefined();
    expect(pickSelection(fleet, rows, undefined)).toBeUndefined();
  });
});

describe("incremental session lists", () => {
  it("takes the newest activity timestamp, not the bridge's read time", () => {
    const rows = [
      session({ id: "a", updatedAt: at(30), asOf: at(1) }),
      session({ id: "b", updatedAt: at(10), asOf: at(30) }),
    ];
    expect(newestStamp(rows)).toBe(at(10));
    expect(newestStamp([session({ id: "c", updatedAt: undefined, createdAt: at(60) })])).toBe(at(60));
    expect(newestStamp([])).toBeUndefined();
  });

  it("counts a task update as movement, even when the session's own clock did not move", () => {
    const task = { id: "render", label: "Rendering", state: "active" as const, at: at(30), updatedAt: at(2) };
    expect(newestStamp([session({ id: "d", updatedAt: at(30), progress: [task] })])).toBe(at(2));
  });

  it("merges changed rows over the last known list without dropping untouched ones", () => {
    const old = session({ id: "a", title: "old", updatedAt: at(5) });
    const untouched = session({ id: "b", title: "b", updatedAt: at(10) });
    const changed = session({ id: "a", title: "new", updatedAt: at(20) });
    const merged = mergeChangedRows([old, untouched], [changed]);
    expect(merged.find((row) => row.id === "a")?.title).toBe("new");
    expect(merged.find((row) => row.id === "b")?.title).toBe("b");
    const known = [old];
    expect(mergeChangedRows(known, [])).toBe(known);
  });
});
