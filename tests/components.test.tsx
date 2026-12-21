import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Avatar } from "../src/ui/Avatar";
import { AgentTree } from "../src/components/AgentTree";
import { SessionDetail } from "../src/components/SessionDetail";
import { AgentPage } from "../src/components/AgentPage";
import { agents, fixtureNow, fixtureSessions } from "./fixtures/canonical";
import { avatarHue, TURN_TAIL_GRACE_MS } from "../src/lib/derive";
import { NOTHING, readKey } from "../src/lib/unread";
import type { Agent, Capabilities, HubThreadSummary, Session, SessionItem } from "../src/types";

const caps: Capabilities = {
  sessions: true,
  primarySession: false,
  tasks: false,
  approvals: false,
  artifacts: false,
  modelSwitch: false,
  streaming: "poll",
};

const NOW = fixtureNow;
const coral = fixtureSessions["coral/aerie-main"];
const fennel = fixtureSessions["fennel/dsh-agent-host:9207"];
const willow = fixtureSessions["willow/dsh-agent-host:9205"];
const hazel = fixtureSessions["hazel/dsh-agent-host:9202"];

const noop = () => {};

describe("AgentTree — one column, sessions nested in their agent", () => {
  const tree = (over: Partial<Parameters<typeof AgentTree>[0]> = {}) =>
    render(
      <AgentTree
        agents={agents}
        sessions={fixtureSessions}
        attention={{ coral: 2 }}
        expanded={new Set(["coral"])}
        onToggle={noop}
        onSelect={noop}
        now={NOW}
        {...over}
      />,
    );
  const threadOf = (row: HTMLElement) => row.closest("li")?.querySelector(".tree-thread") ?? null;

  it("lists every agent with a live or dead dot", () => {
    tree();
    const rail = screen.getByRole("navigation", { name: "agents" });
    for (const name of ["Fennel", "Willow", "Grove", "Juniper", "Maple", "Coral", "Hazel"]) expect(within(rail).getByText(name)).toBeInTheDocument();
    expect(screen.getByTestId("agent-hazel").querySelector(".dot-off")).toBeTruthy();
    expect(screen.getByTestId("agent-grove").querySelector(".dot-on")).toBeTruthy();
    expect(screen.getByTestId("agent-fennel").querySelector(".dot-on")).toBeTruthy();
  });

  it("has no rail header: the mark is gone and search sits in the footer", () => {
    tree({ onOpenCommand: noop, onOpenSettings: noop, onToggleScheme: noop });
    const rail = screen.getByRole("navigation", { name: "agents" });
    expect(rail.querySelector(".pane-head")).toBeNull();
    expect(rail.querySelector(".logo")).toBeNull();
    expect(within(rail).queryByText("aviary")).toBeNull();
    // the heading stays for the landmark and assistive tech, visually hidden
    expect(within(rail).getByRole("heading", { name: "agents" })).toHaveClass("sr-only");
    expect(within(rail).getByTestId("command-open").closest(".rail-foot")).toBeTruthy();
    expect(within(rail).getByTestId("open-settings").closest(".rail-foot")).toBeTruthy();
    expect(within(rail).getByTestId("scheme-toggle").closest(".rail-foot")).toBeTruthy();
    const footActions = rail.querySelector(".rail-foot-actions")!;
    expect(footActions).toContainElement(within(rail).getByTestId("command-open"));
    expect(footActions).toContainElement(within(rail).getByTestId("open-settings"));
    expect(footActions).toContainElement(within(rail).getByTestId("scheme-toggle"));
  });

  it("puts the computed state on the agent row, not only reachability", () => {
    const running = [{ ...fennel[0], status: "running" as const, approvals: [] }];
    tree({ sessions: { ...fixtureSessions, "fennel/dsh-agent-host:9207": running }, expanded: new Set(["fennel"]) });
    expect(screen.getByTestId("agent-status-fennel")).toHaveTextContent("thinking");
    expect(screen.getByTestId("agent-status-fennel")).toHaveClass("is-running");
    expect(screen.getByTestId(`session-${running[0].id}`)).toHaveTextContent("thinking");
    // Hazel has no reachable runtime, so her state is unreachable whatever her sessions say
    expect(screen.getByTestId("agent-status-hazel")).toHaveTextContent("unreachable");
    expect(screen.getByTestId("agent-status-hazel")).toHaveClass("is-offline");
  });

  it("says working while a background task outlives the turn", () => {
    const task = { id: "t1", label: "render", state: "active" as const, at: NOW.toISOString(), updatedAt: NOW.toISOString() };
    const busy = [{ ...fennel[0], status: "idle" as const, progress: [task], approvals: [] }];
    tree({ sessions: { ...fixtureSessions, "fennel/dsh-agent-host:9207": busy }, expanded: new Set(["fennel"]) });
    expect(screen.getByTestId("agent-status-fennel")).toHaveTextContent("working");
    expect(screen.getByTestId("agent-status-fennel")).toHaveClass("is-working");
    expect(screen.getByTestId(`session-${busy[0].id}`)).toHaveTextContent("working");
  });

  it("names an agent's only runtime in its own row instead of spending a row on it", () => {
    tree();
    expect(screen.getByTestId("agent-fennel")).toHaveTextContent("dsh · fennel");
    expect(screen.getByTestId("agent-coral")).toHaveTextContent("aerie · coral");
    expect(screen.queryByTestId("runtime-fennel-dsh-agent-host:9207")).toBeNull();
  });

  it("lists runtimes underneath only when the agent runs in more than one place", () => {
    const twinned: Agent[] = [
      {
        id: "coral",
        name: "Coral",
        runtimes: [
          { id: "aerie-main", kind: "aerie", host: "aerie-host", instance: "coral", endpoint: ":8443", reachable: true, capabilities: caps },
          { id: "dsh-agent-host:9201", kind: "dsh", host: "agent-host", instance: "coral", endpoint: ":9201", reachable: false, capabilities: caps },
        ],
      },
    ];
    tree({ agents: twinned, sessions: {}, expanded: new Set(["coral"]) });
    expect(screen.getByTestId("agent-coral")).toHaveTextContent("2 runtimes");
    expect(screen.getByTestId("runtime-coral-dsh-agent-host:9201")).toHaveTextContent("unreachable");
  });

  it("hides an agent's sessions until the group is open, and says so for assistive tech", async () => {
    const onToggle = vi.fn();
    tree({ expanded: new Set(), onToggle });
    expect(screen.queryByTestId("session-task-ci")).toBeNull();
    const row = screen.getByRole("button", { name: /^Coral/ });
    expect(row).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(row);
    expect(onToggle).toHaveBeenCalledWith("coral");
  });

  it("puts the primary session first inside the group and labels it main", () => {
    tree();
    const list = screen.getByRole("list", { name: "sessions — Coral" });
    const rows = within(list).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("main");
    expect(rows[0]).toHaveTextContent("the thread");
  });

  it("keeps task rows labelled with their status and deadline", () => {
    tree();
    const ci = screen.getByTestId("session-task-ci");
    expect(ci).toHaveTextContent("task");
    expect(ci).toHaveTextContent("waiting");
    expect(ci).toHaveTextContent(/CI · \d{2}:\d{2}/);
    const overdue = screen.getByTestId("session-task-overdue");
    expect(overdue).toHaveTextContent(/overdue by 4m/);
    expect(overdue).toHaveTextContent("needs a decision");
  });

  it("reports the agent, the runtime and the session together — a row belongs to all three", async () => {
    const onSelect = vi.fn();
    tree({ onSelect });
    await userEvent.click(screen.getByTestId("session-task-ci"));
    expect(onSelect).toHaveBeenCalledWith("coral", "aerie-main", "task-ci");
  });

  it("shows the age, not an hour, and leaves the source word to the agent page", () => {
    const surfaced = { ...coral[0], surface: "aviary" as const };
    tree({ sessions: { ...fixtureSessions, "coral/aerie-main": [surfaced] } });
    const row = screen.getByTestId("session-sess-main");
    const time = row.querySelector("time");
    // the age is when the chat last moved
    expect(time).toHaveTextContent("29m ago");
    expect(time).toHaveAttribute("datetime", surfaced.updatedAt);
    expect(within(row).queryByTestId("source-aviary")).toBeNull();
  });

  it("falls back to when a chat was born when the harness reports no last move", () => {
    const silent = { ...coral[0], updatedAt: undefined };
    tree({ sessions: { ...fixtureSessions, "coral/aerie-main": [silent] } });
    const time = screen.getByTestId("session-sess-main").querySelector("time");
    expect(time).toHaveTextContent("2d ago");
    expect(time).toHaveAttribute("datetime", silent.createdAt);
  });

  it("puts the highlight on the session and never on the group that contains it", () => {
    tree({ selectedAgent: "coral", selectedSession: "sess-main", expanded: new Set(["coral"]) });
    expect(screen.getByTestId("session-sess-main")).toHaveClass("is-selected");
    expect(screen.getByTestId("session-sess-main").closest(".session-row-line")).toHaveClass("is-selected");
    // a filled agent row above a filled session row is two highlights for one choice
    expect(screen.getByTestId("agent-coral").querySelector("button")).not.toHaveClass("is-selected");
  });

  it("marks only the caret when the open session is hidden inside a collapsed group", () => {
    tree({ selectedAgent: "coral", selectedSession: "sess-main", expanded: new Set() });
    const row = screen.getByTestId("agent-coral");
    expect(row.querySelector(".twisty")).toHaveClass("holds-open");
    expect(row.querySelector("button")).not.toHaveClass("is-selected");
    expect(screen.getByTestId("agent-fennel").querySelector(".twisty")).not.toHaveClass("holds-open");
  });

  it("marks the selected row for assistive tech and has no primary marker on a DSH runtime", () => {
    tree({ selectedSession: "task-ci", expanded: new Set(["fennel", "coral"]) });
    expect(screen.getByTestId("session-task-ci")).toHaveAttribute("aria-current", "true");
    const dsh = screen.getByRole("list", { name: "sessions — Fennel" });
    expect(within(dsh).queryByText("main")).toBeNull();
  });

  it("draws the thread from the agent down to the selected session, and no further", () => {
    tree({ selectedAgent: "coral", selectedSession: "task-ci" });
    const list = screen.getByRole("list", { name: "sessions — Coral" });
    const rows = within(list).getAllByRole("button");
    const at = rows.findIndex((row) => row === screen.getByTestId("session-task-ci"));
    expect(at).toBeGreaterThan(0);
    for (const row of rows.slice(0, at)) expect(threadOf(row)).toHaveClass("is-through");
    expect(threadOf(rows[at])).toHaveClass("is-to");
    for (const row of rows.slice(at + 1)) expect(threadOf(row)).toBeNull();
  });

  it("hands the thread to the row under the pointer and gives it back", async () => {
    tree({ selectedAgent: "coral", selectedSession: "sess-main" });
    const list = screen.getByRole("list", { name: "sessions — Coral" });
    const rows = within(list).getAllByRole("button");
    const selected = screen.getByTestId("session-sess-main");
    const hovered = rows[rows.length - 1];
    expect(threadOf(selected)).toHaveClass("is-to");
    await userEvent.hover(hovered);
    expect(threadOf(hovered)).toHaveClass("is-to");
    expect(threadOf(selected)).toHaveClass("is-through");
    await userEvent.unhover(hovered);
    expect(threadOf(selected)).toHaveClass("is-to");
    expect(threadOf(hovered)).toBeNull();
  });

  it("eases a group open and closed, keeping the rows only for the brief exit animation", async () => {
    const props = {
      agents,
      sessions: fixtureSessions,
      attention: {},
      onToggle: noop,
      onSelect: noop,
      now: NOW,
    };
    const view = render(<AgentTree {...props} expanded={new Set()} />);
    expect(screen.queryByRole("list", { name: "sessions — Fennel" })).toBeNull();
    view.rerender(<AgentTree {...props} expanded={new Set(["fennel"])} />);
    const opened = screen.getByRole("list", { name: "sessions — Fennel" });
    expect(opened.closest(".rail-collapse")).toHaveClass("is-entering");
    await waitFor(() => expect(opened.closest(".rail-collapse")).not.toHaveClass("is-entering"));

    view.rerender(<AgentTree {...props} expanded={new Set()} />);
    const closing = document.querySelector(".rail-collapse.is-closing");
    expect(closing).not.toBeNull();
    expect(closing?.querySelector(".session-row")).not.toBeNull();
    await waitFor(() => expect(document.querySelector(".rail-collapse.is-closing")).toBeNull());
    expect(screen.queryByRole("list", { name: "sessions — Fennel" })).toBeNull();
  });

  it("says an open group is empty rather than rendering nothing", () => {
    tree({ expanded: new Set(["willow"]), sessions: { ...fixtureSessions, "willow/dsh-agent-host:9205": [] } });
    expect(screen.getByTestId("no-sessions-willow")).toHaveTextContent("no sessions");
  });

  it("says loading agents before the roster arrives", () => {
    tree({ agents: [], loading: true });
    expect(screen.getByTestId("loading-agents")).toHaveTextContent("loading agents");
  });

  it("says loading sessions for a group whose list has not arrived", () => {
    const sessions = { ...fixtureSessions };
    delete sessions["willow/dsh-agent-host:9205"];
    tree({ sessions, expanded: new Set(["willow"]) });
    expect(screen.getByTestId("loading-sessions-willow")).toHaveTextContent("loading sessions");
    expect(screen.queryByTestId("no-sessions-willow")).toBeNull();
  });

  it("caps a long group and offers the rest", async () => {
    const many: Session[] = Array.from({ length: 9 }, (_, i) => ({
      id: `s-${i}`,
      title: `session ${i}`,
      primary: false,
      acceptsTurns: true,
      origin: "session" as const,
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: NOW.toISOString(),
      asOf: new Date(NOW.getTime() - i * 60_000).toISOString(),
    }));
    tree({ sessions: { "coral/aerie-main": many }, expanded: new Set(["coral"]) });
    expect(within(screen.getByRole("list", { name: "sessions — Coral" })).getAllByRole("button")).toHaveLength(6);
    await userEvent.click(screen.getByRole("button", { name: "3 more" }));
    expect(within(screen.getByRole("list", { name: "sessions — Coral" })).getAllByRole("button")).toHaveLength(9);
  });

  it("shows an attention badge only when something needs a decision", () => {
    tree({ attention: { coral: 2, fennel: 0 } });
    expect(screen.getByTestId("attention-coral")).toHaveTextContent("2");
    expect(screen.queryByTestId("attention-fennel")).toBeNull();
  });

  it("overlays the agent's + and ... actions just before the caret, leaving the attention count in the row", () => {
    tree({ attention: { coral: 2 }, onCreate: noop, onOpenAgent: noop });
    const coral = screen.getByTestId("agent-coral");
    const attention = within(coral).getByTestId("attention-coral");
    expect(attention.closest(".row-end")).toBeTruthy();
    expect(attention.closest(".agent-actions")).toBeNull();

    const fennel = screen.getByTestId("agent-fennel");
    const actions = fennel.querySelector(".agent-actions")!;
    const plus = within(fennel).getByTestId("new-session-fennel");
    const more = within(fennel).getByTestId("agent-more-fennel");
    expect(actions).toContainElement(plus);
    expect(actions).toContainElement(more);
    const twisty = fennel.querySelector(".agent-twisty")!;
    expect(actions.contains(twisty)).toBe(false);
    expect(actions.compareDocumentPosition(twisty)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows what is new beside what waits: the unread count in its own pill, the decisions in theirs", () => {
    tree({
      attention: { coral: 2 },
      unread: { coral: { fresh: true, count: 3 }, fennel: { fresh: true, count: 0 }, hazel: NOTHING },
    });
    expect(screen.getByTestId("unread-coral")).toHaveTextContent("3");
    expect(screen.getByTestId("unread-coral").querySelector(".sr-only")).toHaveTextContent("3 unread");
    expect(screen.getByTestId("attention-coral")).toHaveTextContent("2");
    // a chat that changed without a new message is marked, and not counted as a message
    expect(screen.getByTestId("unread-fennel")).toHaveClass("unread-dot");
    expect(screen.getByTestId("unread-fennel")).toHaveTextContent("new activity");
    expect(screen.queryByTestId("unread-hazel")).toBeNull();
  });

  it("gives each agent a monogram from its theme, and falls back to its id when it has none", () => {
    tree();
    const fennel = screen.getByTestId("avatar-fennel");
    expect(fennel).toHaveTextContent("F");
    expect(fennel.style.getPropertyValue("--avatar-hue")).toBe("165"); // declared hue
    // an agent whose avatar is deliberately not its voice: another hue, its own monogram
    const hazel = screen.getByTestId("avatar-hazel");
    expect(hazel).toHaveTextContent("H");
    expect(hazel.style.getPropertyValue("--avatar-hue")).toBe("24");
    // no theme at all → the id still decides, deterministically
    tree({
      agents: [{ id: "ada", name: "Ada Lovelace", runtimes: [{ id: "r", kind: "dsh", host: "h", instance: "ada", endpoint: ":1", reachable: true, capabilities: caps }] }],
    });
    expect(screen.getByTestId("avatar-ada").style.getPropertyValue("--avatar-hue")).toBe(String(avatarHue("ada")));
    // an explicit two-letter monogram still wins over the name's first letter
    tree({
      agents: [{ id: "ada", name: "Ada Lovelace", theme: { avatar: { hue: 300, initials: "AL" } }, runtimes: [{ id: "r", kind: "dsh", host: "h", instance: "ada", endpoint: ":1", reachable: true, capabilities: caps }] }],
    });
    expect(screen.getAllByTestId("avatar-ada")[1]).toHaveTextContent("AL");
    expect(screen.getAllByTestId("avatar-ada")[1].style.getPropertyValue("--avatar-hue")).toBe("300");
    // the name is the accessible label; the monogram must not be read twice
    expect(fennel).toHaveAttribute("aria-hidden", "true");
  });

  it("shows pinned sessions above the agents with the agent's face and an aura when sensitive", async () => {
    const coralAgent = agents.find((agent) => agent.id === "coral")!;
    const fennelAgent = agents.find((agent) => agent.id === "fennel")!;
    const coralRuntime = coralAgent.runtimes[0];
    const fennelRuntime = fennelAgent.runtimes[0];
    const coralSession = coral[0];
    const fennelSession = fennel[0];
    const coralScope = readKey("coral", coralRuntime.id, coralSession.id);
    const fennelScope = readKey("fennel", fennelRuntime.id, fennelSession.id);
    const onSelect = vi.fn();
    const onTogglePin = vi.fn();
    const onToggleClosed = vi.fn(async () => true);
    tree({
      expanded: new Set(),
      selectedAgent: "coral",
      selectedSession: coralSession.id,
      pinned: [
        { scope: coralScope, agent: coralAgent, runtime: coralRuntime, session: coralSession },
        { scope: fennelScope, agent: fennelAgent, runtime: fennelRuntime, session: fennelSession },
      ],
      pinnedScopes: [coralScope, fennelScope],
      sensitiveSessions: { [coralScope]: "nsfw" },
      onSelect,
      onTogglePin,
      onToggleClosed,
    });
    const rail = screen.getByRole("navigation", { name: "agents" });
    const shelf = screen.getByTestId("rail-pinned");
    expect(within(rail).getByTestId("rail-pinned")).toBe(shelf);
    expect(shelf.compareDocumentPosition(rail.querySelector(".rail-list")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const pinnedRows = Array.from(shelf.querySelectorAll(".pinned-row"));
    expect(pinnedRows).toHaveLength(2);
    expect(pinnedRows[0]).toHaveTextContent(coralSession.title);
    expect(pinnedRows[0]).toHaveTextContent("Coral");
    expect(within(shelf).getByTestId(`pinned-session-${coralSession.id}`)).toHaveAttribute("aria-current", "true");
    expect(within(shelf).getByTestId("pinned-avatar-coral")).toBeInTheDocument();
    expect(pinnedRows[0].querySelector(".avatar-aura")).not.toBeNull();
    // a normal pinned chat has no aura; the sensitive one is the only ring on the shelf
    expect(pinnedRows[1]).toHaveTextContent(fennelSession.title);
    expect(pinnedRows[1]).toHaveTextContent("Fennel");
    expect(pinnedRows[1].querySelector(".avatar-aura")).toBeNull();

    await userEvent.click(pinnedRows[0] as HTMLElement);
    expect(onSelect).toHaveBeenCalledWith("coral", coralRuntime.id, coralSession.id);
    await userEvent.click(within(shelf).getByTestId(`pinned-unpin-${coralSession.id}`));
    expect(onTogglePin).toHaveBeenCalledWith("coral", coralRuntime.id, coralSession.id);
    const pinnedClose = within(shelf).getByTestId(`pinned-close-${coralSession.id}`);
    expect(pinnedClose).toHaveAccessibleName(`close ${coralSession.title}`);
    expect(pinnedClose).toHaveTextContent("");
    expect(pinnedClose.querySelector("svg")).toBeTruthy();
    await userEvent.click(pinnedClose);
    expect(onToggleClosed).toHaveBeenCalledWith("coral", coralRuntime.id, coralSession.id, true);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("offers a pin toggle beside each session row, without stealing the row's own click", async () => {
    const coralAgent = agents.find((agent) => agent.id === "coral")!;
    const runtime = coralAgent.runtimes[0];
    const target = coral.find((session) => session.id === "sess-main")!;
    const other = coral.find((session) => session.id === "task-ci")!;
    const targetScope = readKey("coral", runtime.id, target.id);
    const onTogglePin = vi.fn();
    const onSelect = vi.fn();
    tree({ expanded: new Set(["coral"]), pinnedScopes: [targetScope], onTogglePin, onSelect });

    const row = screen.getByTestId(`session-${target.id}`);
    const pinnedPin = screen.getByTestId(`session-pin-${target.id}`);
    expect(row).not.toContainElement(pinnedPin);
    expect(pinnedPin).toHaveAttribute("aria-pressed", "true");
    expect(pinnedPin).toHaveAccessibleName(`pin ${target.title}`);
    expect(pinnedPin).toHaveAttribute("title", "Unpin from the top of the rail");
    expect(pinnedPin).toHaveClass("is-pinned");
    await userEvent.click(pinnedPin);
    expect(onTogglePin).toHaveBeenCalledWith("coral", runtime.id, target.id);
    expect(onSelect).not.toHaveBeenCalled();

    const otherPin = screen.getByTestId(`session-pin-${other.id}`);
    expect(otherPin).toHaveAttribute("aria-pressed", "false");
    expect(otherPin).toHaveAccessibleName(`pin ${other.title}`);
    expect(otherPin).toHaveAttribute("title", "Pin to the top of the rail");
    await userEvent.click(otherPin);
    expect(onTogglePin).toHaveBeenLastCalledWith("coral", runtime.id, other.id);
    await userEvent.click(screen.getByTestId(`session-${other.id}`));
    expect(onSelect).toHaveBeenCalledWith("coral", runtime.id, other.id);
  });

  it("offers an icon-only close toggle beside the pin, without stealing the row's click", async () => {
    const coralAgent = agents.find((agent) => agent.id === "coral")!;
    const runtime = coralAgent.runtimes[0];
    const target = coral.find((session) => session.id === "sess-main")!;
    const onToggleClosed = vi.fn(async () => true);
    const onSelect = vi.fn();
    tree({ expanded: new Set(["coral"]), onTogglePin: noop, onToggleClosed, onSelect });

    const pin = screen.getByTestId(`session-pin-${target.id}`);
    const close = screen.getByTestId(`session-close-${target.id}`);
    expect(screen.getByTestId(`session-${target.id}`)).not.toContainElement(close);
    expect(close).toHaveAccessibleName(`close ${target.title}`);
    expect(close).toHaveAttribute("title", "Close this session (hide from the rail)");
    expect(close).toHaveTextContent("");
    expect(close.querySelector("svg")).toBeTruthy();
    expect(close.closest(".session-actions")).toBeTruthy();
    expect(pin.compareDocumentPosition(close)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    await userEvent.click(close);
    expect(onToggleClosed).toHaveBeenCalledWith("coral", runtime.id, target.id, true);
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("disables closing a running session and reports a refusal on the row", async () => {
    const running = { ...coral[0], status: "running" as const };
    tree({
      sessions: { ...fixtureSessions, "coral/aerie-main": [running] },
      expanded: new Set(["coral"]),
      onToggleClosed: vi.fn(async () => true),
    });
    const blocked = screen.getByTestId(`session-close-${running.id}`);
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAttribute("title", "Finish or stop the turn first");
  });

  it("turns the close glyph into an alert when the harness refuses", async () => {
    const target = coral[0];
    const refused = vi.fn(async () => false);
    tree({ expanded: new Set(["coral"]), onToggleClosed: refused });
    const close = screen.getByTestId(`session-close-${target.id}`);
    await userEvent.click(close);
    await waitFor(() => expect(close).toHaveAttribute("aria-label", `could not close ${target.title}`));
    expect(close).toHaveClass("is-failed");
    expect(close).toHaveAttribute("title", "Could not close this session");
    expect(refused).toHaveBeenCalledWith("coral", "aerie-main", target.id, true);
  });
});

describe("Rows — one anatomy for agents and sessions", () => {
  it("gives an agent row and a session row the same body and lead", () => {
    render(
      <AgentTree
        agents={agents}
        sessions={fixtureSessions}
        attention={{}}
        expanded={new Set(["fennel"])}
        onToggle={noop}
        onSelect={noop}
        now={NOW}
      />,
    );
    const agentRow = screen.getByTestId("agent-fennel").querySelector("button");
    const sessionRow = screen.getByTestId(`session-${fennel[0].id}`);
    for (const row of [agentRow, sessionRow]) {
      expect(row).toHaveClass("row");
      expect(row?.querySelector(".row-body .row-title")).toBeTruthy();
      expect(row?.querySelector(".avatar, .row-lead")).toBeTruthy();
    }
  });
});


describe("Unread — a chat with something new in it", () => {
  const runtime = "dsh-agent-host:9207";
  const tree = (sessionUnread: Parameters<typeof AgentTree>[0]["sessionUnread"] = {}, unread: Parameters<typeof AgentTree>[0]["unread"] = {}) =>
    render(
      <AgentTree
        agents={agents}
        sessions={fixtureSessions}
        attention={{}}
        unread={unread}
        sessionUnread={sessionUnread}
        expanded={new Set(["fennel"])}
        onToggle={noop}
        onSelect={noop}
        now={NOW}
      />,
    );

  it("carries a heavier title and the count at the end of its meta line, and says the number to a screen reader", () => {
    tree({ [readKey("fennel", runtime, fennel[0].id)]: { fresh: true, count: 120 } });
    const row = screen.getByTestId(`session-${fennel[0].id}`);
    expect(row.querySelector(".row-title")).toHaveClass("is-unread");
    const mark = within(row).getByTestId(`unread-${fennel[0].id}`);
    // the pill never grows past three characters
    expect(mark).toHaveTextContent("99+");
    expect(mark.parentElement?.lastElementChild).toBe(mark);
    expect(row).toHaveAccessibleName(/120 unread/);
  });

  it("leaves a chat with nothing new exactly as it was", () => {
    tree({ [readKey("fennel", runtime, fennel[0].id)]: { fresh: true, count: 1 } });
    const other = screen.getByTestId(`session-${fennel[1].id}`);
    expect(other.querySelector(".row-title")).not.toHaveClass("is-unread");
    expect(within(other).queryByTestId(`unread-${fennel[1].id}`)).toBeNull();
    expect(other).not.toHaveAccessibleName(/unread/);
  });

  it("is a point, not a number, when the chat changed without a new message", () => {
    tree({ [readKey("fennel", runtime, fennel[0].id)]: { fresh: true, count: 0 } });
    const mark = screen.getByTestId(`unread-${fennel[0].id}`);
    expect(mark).toHaveClass("unread-dot");
    expect(mark).not.toHaveTextContent(/\d/);
    expect(screen.getByTestId(`session-${fennel[0].id}`)).toHaveAccessibleName(/new activity/);
  });

  it("puts the agent's total in the badge slot", () => {
    tree({}, { fennel: { fresh: true, count: 4 } });
    expect(screen.getByTestId("unread-fennel")).toHaveTextContent("4");
    expect(screen.getByTestId("unread-fennel").closest(".row-end")).toBeTruthy();
  });
});

describe("SessionDetail — state you cannot infer from the transcript", () => {
  const renderDetail = (session: Session, onDecide = vi.fn(), onSend = vi.fn()) =>
    render(<SessionDetail session={session} now={NOW} onDecide={onDecide} onSend={onSend} />);

  it("shows a failed turn at the tail as a failure, not as a reply", () => {
    const failed: Session = {
      ...coral[0],
      lastError: {
        message: "400: the provider refused the turn",
        code: "INVALID_REQUEST",
        turn: 10,
        at: NOW.toISOString(),
      },
    };
    renderDetail(failed);
    const card = screen.getByTestId("turn-error");
    expect(card).toHaveTextContent("the last turn did not finish");
    expect(card).toHaveTextContent("400: the provider refused the turn");
    expect(card).toHaveTextContent("INVALID_REQUEST");
    expect(card).toHaveTextContent("turn 10");
    expect(card).toHaveAttribute("role", "alert");
  });

  it("resends the failed turn's last human message", async () => {
    const failed: Session = {
      ...coral[0],
      lastError: { message: "Insufficient Balance", code: "QUOTA", at: NOW.toISOString() },
    };
    const onSend = vi.fn();
    renderDetail(failed, vi.fn(), onSend);
    const card = screen.getByTestId("turn-error");
    await userEvent.click(within(card).getByRole("button", { name: "resend the message" }));
    expect(onSend).toHaveBeenCalledWith("what are you working on?");
  });

  it("does not offer to resend a turn while the session is running", () => {
    const running: Session = {
      ...coral[0],
      status: "running",
      lastError: { message: "Insufficient Balance", code: "QUOTA", at: NOW.toISOString() },
    };
    renderDetail(running);
    expect(within(screen.getByTestId("turn-error")).queryByRole("button", { name: "resend the message" })).toBeNull();
  });

  it("names the session's state in the chat header, not only in the tree", () => {
    const waiting = coral.find((s) => s.id === "task-ci") as Session;
    renderDetail(waiting);
    expect(screen.getByTestId("session-status")).toHaveTextContent("waiting");

    const overdue = coral.find((s) => s.id === "task-overdue") as Session;
    renderDetail(overdue);
    // the decision waiting on a human is in the header too, next to the state
    expect(screen.getAllByTestId("session-header")[1]).toHaveTextContent("needs a decision");
  });

  it("puts the way back, the agent, the session, the model and the meter in one header on a phone", () => {
    // the phone used to stack a back bar above this header; agent and conversation belong in one band
    const agent = agents.find((a) => a.id === "fennel");
    render(
      <SessionDetail
        session={fennel[0]}
        agent={agent}
        runtime={agent?.runtimes[0]}
        compact
        onBack={vi.fn()}
        now={NOW}
        onDecide={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    const header = screen.getByTestId("session-header");
    expect(within(header).getByTestId("mbar-back")).toHaveAccessibleName("back to agents");
    expect(within(header).getByTestId("mbar-agent")).toHaveTextContent("Fennel");
    expect(within(header).getByTestId("mbar-agent")).toHaveTextContent("dsh · fennel");
    expect(header).toHaveTextContent("Release triage");
    const model = within(header).getByRole("button", { name: "model history" });
    expect(model).toHaveTextContent("deepseek-flash");
    // the provider is a laptop-header fact; the phone line keeps the model that served the turn
    expect(model).not.toHaveTextContent("deepseek-official/");
    expect(within(header).getByRole("meter", { name: "context" })).toBeInTheDocument();
    expect(within(header).getByTestId("session-state")).toBeInTheDocument();
  });

  it("shows the model that served the last turn, with its change history on demand", async () => {
    renderDetail(fennel[0]);
    const chip = screen.getByRole("button", { name: "model history" });
    expect(chip).toHaveTextContent("deepseek-official/deepseek-flash");
    expect(chip).toHaveTextContent("2 changes");
    await userEvent.click(chip);
    const dialog = screen.getByRole("dialog", { name: "model history" });
    expect(within(dialog).getByText(/MiniMax-M3.1-Flash/)).toBeInTheDocument();
    expect(within(dialog).getByText(/deepseek-flash/)).toBeInTheDocument();
  });

  it("renders context as tokens of a window, never a percentage", () => {
    renderDetail(fennel[0]);
    const meter = screen.getByRole("meter", { name: "context" });
    expect(meter).toHaveAttribute("aria-valuenow", "116307");
    expect(meter).toHaveAttribute("aria-valuemax", "1000000");
    expect(screen.getByText("116k / 1M")).toBeInTheDocument();
  });

  it("collapses a command to one line: tool, what it ran, and the result inside it", () => {
    renderDetail(fennel[0]);
    const tool = screen.getByTestId("tool-i-tool-1");
    expect(tool.tagName.toLowerCase()).toBe("details");
    expect(tool.querySelector(".command-name")).toHaveTextContent("bash");
    expect(tool.querySelector(".command-text")).toHaveTextContent("disk-check /dev/sda1");
    // a result follows this call in the run, so it has ended even though this row is the call
    expect(tool.querySelector(".command-state")).toHaveTextContent("done");
    // the response belongs to the call that asked for it, not to a sibling row
    expect(tool).toHaveAttribute("data-result-id", "i-tool-2");
    expect(tool.querySelector(".command-body")).toHaveTextContent("exit 0 · warnings 0");
    // closed by default: the output exists in the DOM but is not shown
    expect(tool).not.toHaveAttribute("open");
  });

  it("folds a run of tool calls into one badge, opened to paired commands", () => {
    // a turn can be two hundred calls; the transcript should read as a conversation with a trace in it
    const tool = (id: string, state: "start" | "end", summary: string): SessionItem => ({
      id,
      role: "tool",
      text: state === "end" ? summary : "",
      at: NOW.toISOString(),
      tool: { name: "bash", state, summary },
    });
    const run: Session = {
      ...fennel[0],
      items: [
        { id: "u-1", role: "user", text: "check the disk", at: NOW.toISOString() },
        tool("tc-1", "start", "smartctl -a /dev/sda1"),
        tool("tr-1", "end", "exit 0"),
        tool("tc-2", "start", "sensors"),
        tool("tr-2", "end", "exit 0"),
        { id: "a-1", role: "assistant", text: "all clear", at: NOW.toISOString() },
      ],
    };
    renderDetail(run);
    const badge = screen.getByTestId("tool-group-tc-1");
    expect(badge.tagName.toLowerCase()).toBe("details");
    expect(badge.querySelector(".tool-group-count")).toHaveTextContent("2 tool calls");
    expect(badge.querySelector(".tool-group-state")).toHaveTextContent("done");
    expect(badge).not.toHaveAttribute("open");
    // one row per call, each opening to the result that answered it
    expect(within(badge).getByTestId("tool-tc-1")).toHaveTextContent("smartctl -a /dev/sda1");
    expect(within(badge).getByTestId("tool-tc-1").querySelector(".command-body")).toHaveTextContent("exit 0");
    expect(within(badge).getByTestId("tool-tc-2").querySelector(".command-body")).toHaveTextContent("exit 0");
    expect(badge.querySelectorAll(".command")).toHaveLength(2);
    // the result is not a sibling row of its own
    expect(within(badge).queryByTestId("tool-tr-1")).toBeNull();
    expect(within(badge).queryByTestId("tool-tr-2")).toBeNull();
    // and the conversation before and after is not inside the badge
    expect(screen.getByText("check the disk").closest("li")).not.toBe(badge.closest("li"));
    expect(screen.getByText("all clear").closest("li")).not.toBe(badge.closest("li"));
  });

  it("says a tool run is still running until its last call has a result", () => {
    const call: SessionItem = { id: "tc-9", role: "tool", text: "", at: NOW.toISOString(), tool: { name: "bash", state: "start", summary: "sleep 5" } };
    renderDetail({ ...fennel[0], items: [...fennel[0].items.slice(0, 1), call] });
    const badge = screen.getByTestId("tool-group-tc-9");
    expect(badge.querySelector(".tool-group-state")).toHaveTextContent("running");
    // and the call row agrees with the badge: no result follows it yet
    expect(within(badge).getByTestId("tool-tc-9").querySelector(".command-state")).toHaveTextContent("running");
  });

  it("renders a task with no transcript as complete, not as a loading state", () => {
    renderDetail(coral[1]);
    expect(screen.getByTestId("no-transcript")).toHaveTextContent("a task reports outcomes, not messages");
  });

  it("refuses the composer on a task and says why", () => {
    renderDetail(coral[1]);
    expect(screen.getByTestId("composer-reason")).toHaveTextContent("reports outcomes");
    expect(screen.queryByRole("form", { name: "compose" })).toBeNull();
  });

  it("disables the composer while another writer holds the session", () => {
    renderDetail(willow[0]);
    expect(screen.getByTestId("lease-banner")).toHaveTextContent("dsh-willow (pid 3739)");
    expect(screen.getByTestId("composer-reason")).toHaveTextContent("held by dsh-willow");
  });

  it("keeps the composer open while a turn runs, and invites a steer", () => {
    renderDetail(fennel[1]);
    expect(screen.getByLabelText("message")).toHaveAttribute("placeholder", "steer the running turn…");
    expect(screen.queryByTestId("composer-reason")).toBeNull();
  });

  it("shows the agent thinking in the transcript while a turn runs", () => {
    renderDetail(fennel[1]);
    const bubble = screen.getByTestId("thinking");
    expect(bubble).toHaveTextContent("thinking");
    // the dots are decoration; the word is what a screen reader gets
    expect(bubble.querySelector(".thinking-dots")).toHaveAttribute("aria-hidden", "true");
  });

  it("does not show a thinking bubble when the session is idle", () => {
    renderDetail(coral[0]);
    expect(screen.queryByTestId("thinking")).toBeNull();
  });

  it("sends a message from an idle session", async () => {
    const onSend = vi.fn();
    renderDetail(coral[0], vi.fn(), onSend);
    await userEvent.type(screen.getByLabelText("message"), "status of the reindex?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith("status of the reindex?");
  });

  it("will not send an empty message", async () => {
    const onSend = vi.fn();
    renderDetail(coral[0], vi.fn(), onSend);
    await userEvent.type(screen.getByLabelText("message"), "   ");
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
    expect(onSend).not.toHaveBeenCalled();
  });

  it("jumps to the steer inside the transcript, never the page", async () => {
    // A steer goes into a turn that is already running, so its line sits above the tool traces. The
    // marker scrolls the transcript only: `scrollIntoView` also moved every ancestor, which shifted the
    // whole window instead of the line (2026-12-08).
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", { value: scrollIntoView, configurable: true });
    const steered: Session = {
      ...fennel[0],
      status: "running",
      items: [
        { id: "u-echo", role: "user", text: "check the fans", at: NOW.toISOString() },
        { id: "tc-1", role: "tool", text: "", tool: { name: "bash", state: "start", summary: "sensors" }, at: NOW.toISOString() },
      ],
    };
    render(
      <SessionDetail
        session={steered}
        now={NOW}
        onDecide={vi.fn()}
        onSend={vi.fn()}
        steerNote={{ text: "check the fans", at: NOW.toISOString(), localId: "local-1" }}
      />,
    );
    const note = document.querySelector(".steer-note") as HTMLElement;
    expect(note).toHaveTextContent(/delivered into the running turn at \d{2}:\d{2}/);
    const body = document.querySelector(".detail-body") as HTMLElement;
    Object.defineProperty(body, "clientHeight", { configurable: true, get: () => 200 });
    Object.defineProperty(body, "getBoundingClientRect", { configurable: true, value: () => ({ top: 0, height: 200, bottom: 200, left: 0, right: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) }) });
    body.scrollTop = 400;
    const target = document.querySelector('[data-testid="item-u-echo"]') as HTMLElement;
    Object.defineProperty(target, "getBoundingClientRect", { configurable: true, value: () => ({ top: 100, height: 20, bottom: 120, left: 0, right: 0, width: 0, x: 0, y: 100, toJSON: () => ({}) }) });
    await userEvent.click(within(note).getByRole("button", { name: "jump to it" }));
    // 400 + 100 - 0 - (200 - 20) / 2 = 410
    expect(body.scrollTop).toBe(410);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("keeps the steer note only while the turn it went into is running", () => {
    // "delivered into the running turn" is a claim about a turn; once the turn is over the note would
    // outlive it and a later reply would look like the one the steer landed in
    const steerNote = { text: "check the fans", at: NOW.toISOString(), localId: "local-1" };
    const steered: Session = {
      ...fennel[0],
      status: "running",
      items: [{ id: "u-echo", role: "user", text: "check the fans", at: NOW.toISOString() }],
    };
    const page = (status: string) => (
      <SessionDetail session={{ ...steered, status }} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} steerNote={steerNote} />
    );
    const { rerender } = render(page("running"));
    expect(document.querySelector(".steer-note")).not.toBeNull();
    rerender(page("idle"));
    expect(document.querySelector(".steer-note")).toBeNull();
  });

  it("jumps to this steer, not an older line that said the same words", () => {
    // the words repeat across turns; the newest copy is the one the steer landed on, and the note's
    // clock is that line's — pointing at an older turn would be a jump to the wrong place
    const steered: Session = {
      ...fennel[0],
      status: "running",
      items: [
        { id: "u-old", role: "user", text: "check the fans", at: "2020-01-01T06:13:00.000Z" },
        { id: "a-old", role: "assistant", text: "the fans are fine", at: "2020-01-01T06:14:00.000Z" },
        { id: "u-new", role: "user", text: "check the fans", at: "2020-01-01T07:42:00.000Z" },
      ],
    };
    render(
      <SessionDetail
        session={steered}
        now={NOW}
        onDecide={vi.fn()}
        onSend={vi.fn()}
        steerNote={{ text: "check the fans", at: "2020-01-01T07:42:10.000Z", localId: "local-1" }}
      />,
    );
    expect(document.querySelector(".steer-note")).toHaveTextContent("07:42");
  });

  it("stays on the steered line when the turn keeps talking", () => {
    // the jump is a scroll this page made: a reply that lands a moment later must not pull the
    // reader back to the tail (which is what made "jump to it" look like it did nothing)
    const steerNote = { text: "check the fans", at: NOW.toISOString(), localId: "local-1" };
    const base: Session = {
      ...fennel[0],
      status: "running",
      items: [
        { id: "u-echo", role: "user", text: "check the fans", at: NOW.toISOString() },
        { id: "tc-1", role: "tool", text: "", tool: { name: "bash", state: "start", summary: "sensors" }, at: NOW.toISOString() },
      ],
    };
    const page = (session: Session) => (
      <SessionDetail session={session} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} steerNote={steerNote} />
    );
    const pane = () => document.querySelector(".detail-body") as HTMLElement;
    const measurePane = (scrollHeight: number) => {
      Object.defineProperty(pane(), "scrollHeight", { configurable: true, get: () => scrollHeight });
      Object.defineProperty(pane(), "clientHeight", { configurable: true, get: () => 200 });
    };
    const { rerender } = render(page(base));
    measurePane(1000);
    pane().scrollTop = 400;
    fireEvent.scroll(pane());
    const target = document.querySelector('[data-testid="item-u-echo"]') as HTMLElement;
    Object.defineProperty(target, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ top: 100, height: 20, bottom: 120, left: 0, right: 0, width: 0, x: 0, y: 100, toJSON: () => ({}) }),
    });
    fireEvent.click(within(document.querySelector(".steer-note") as HTMLElement).getByRole("button", { name: "jump to it" }));
    expect(pane().scrollTop).toBe(410);
    measurePane(1200);
    rerender(page({ ...base, items: [...base.items, { id: "a-2", role: "assistant", text: "the fans are fine", at: NOW.toISOString() }] }));
    expect(pane().scrollTop).toBe(410);
    // and the reader is now above the tail, so the way back is offered
    expect(screen.getByTestId("jump-to-latest")).toBeInTheDocument();
  });

  it("lets the chat header size itself without resizing the other columns", () => {
    // A narrow window or larger type can wrap the chat header taller; no root variable ties the rail
    // (which has no header) or the content panel to its height.
    class FakeResizeObserver {
      static callbacks: ResizeObserverCallback[] = [];
      constructor(callback: ResizeObserverCallback) {
        FakeResizeObserver.callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      const { unmount } = render(<SessionDetail session={fennel[0]} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} />);
      const head = document.querySelector(".detail-head") as HTMLElement;
      Object.defineProperty(head, "offsetHeight", { configurable: true, get: () => 96 });
      act(() => {
        for (const callback of FakeResizeObserver.callbacks) callback([], {} as ResizeObserver);
      });
      expect(document.documentElement.style.getPropertyValue("--chat-head-h")).toBe("");
      unmount();
    } finally {
      document.documentElement.style.removeProperty("--chat-head-h");
      vi.unstubAllGlobals();
    }
  });

  it("renders a pending approval and reports the choice", async () => {
    const onDecide = vi.fn();
    renderDetail(coral[2], onDecide);
    const card = screen.getByRole("group", { name: /approval Allow reindex to run/ });
    await userEvent.click(within(card).getByRole("button", { name: "deny" }));
    expect(onDecide).toHaveBeenCalledWith("ap-1", "deny");
  });

  it("offers a pushed artifact to the content panel instead of rendering it in the transcript", async () => {
    const onOpenArtifact = vi.fn();
    render(
      <SessionDetail
        session={coral[0]}
        now={NOW}
        onDecide={vi.fn()}
        onSend={vi.fn()}
        content={{
          open: false,
          count: 2,
          onToggle: vi.fn(),
          onOpenLink: vi.fn(),
          onOpenAttachment: vi.fn(),
          onOpenArtifact,
        }}
      />,
    );
    // the documents live beside the conversation now; the work rail's files pill is the way back
    expect(screen.queryByTestId("artifact-pane")).toBeNull();
    await userEvent.click(screen.getByTestId("work-files-toggle"));
    await userEvent.click(screen.getByTestId("artifact-link-a-1"));
    expect(onOpenArtifact).toHaveBeenCalledWith(expect.objectContaining({ id: "a-1", kind: "html" }));
  });

  it("offers an external artifact as a tab too", async () => {
    const onOpenArtifact = vi.fn();
    render(
      <SessionDetail
        session={coral[0]}
        now={NOW}
        onDecide={vi.fn()}
        onSend={vi.fn()}
        content={{
          open: true,
          count: 2,
          onToggle: vi.fn(),
          onOpenLink: vi.fn(),
          onOpenAttachment: vi.fn(),
          onOpenArtifact,
        }}
      />,
    );
    await userEvent.click(screen.getByTestId("work-files-toggle"));
    await userEvent.click(screen.getByTestId("artifact-link-a-2"));
    expect(onOpenArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ id: "a-2", url: "https://grafana.example.com/d/fleet" }),
    );
  });

  it("flags stale data only when the last read is older than 60 s", () => {
    renderDetail(fennel[0]);
    expect(screen.queryByTestId("stale-banner")).toBeNull();
    renderDetail(hazel[0]);
    expect(screen.getAllByTestId("stale-banner").length).toBe(1);
  });
});

describe("The transcript's right side is the session's counterparty", () => {
  const renderSession = (session: Session) =>
    render(<SessionDetail session={session} agents={agents} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} />);
  const who = () => document.querySelector(".item-user .sr-only");

  it("is the peer agent in an a2a conversation, not the human", () => {
    renderSession({ ...coral[0], surface: "a2a", peer: { id: "willow" }, acceptsTurns: false });
    const line = document.querySelector(".item-user");
    expect(line?.querySelector(".avatar")).toHaveAttribute("data-testid", "avatar-willow");
    expect(line?.querySelector('[data-testid="avatar-avery"]')).toBeNull();
    expect(who()).toHaveTextContent("Willow");
  });

  it("keeps the reader's line on the right and puts another sender on the left with their face and name", () => {
    const items: SessionItem[] = [
      { id: "u-me", role: "user", text: "mine", at: NOW.toISOString(), sender: { kind: "human", id: "avery", name: "Avery Quinn" } },
      { id: "u-cli", role: "user", text: "from the designer", at: NOW.toISOString(), sender: { kind: "human", id: "cli:avery", name: "Avery · via CLI" } },
    ];
    render(
      <SessionDetail
        session={{ ...coral[0], items }}
        agents={agents}
        now={NOW}
        user={{ id: "avery", name: "Avery Quinn", role: "admin" }}
        onDecide={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    const own = document.querySelector('[data-testid="item-u-me"]');
    expect(own).not.toHaveClass("item-left");
    expect(own).toHaveTextContent("you");
    const other = document.querySelector('[data-testid="item-u-cli"]');
    expect(other).toHaveClass("item-left");
    expect(other).toHaveTextContent("Avery · via CLI");
    expect(other?.querySelector(".avatar")).toBeTruthy();
    // a human's words stay literal even on the left; only an agent/system line is Markdown
    expect(other?.querySelector(".bubble-md")).toBeNull();
  });

  it("is the nightly lane for a dream prompt, not the human", () => {
    renderSession({ ...coral[0], surface: "dreaming", acceptsTurns: false });
    const line = document.querySelector(".item-user");
    expect(line?.querySelector(".item-glyph svg")).toBeTruthy();
    expect(line?.querySelector(".avatar")).toBeNull();
    expect(who()).toHaveTextContent("dreaming");
  });

  it("is a Feishu chat for a bound session, not this window's human", () => {
    renderSession({ ...coral[0], surface: "feishu", acceptsTurns: false });
    const line = document.querySelector(".item-user");
    expect(line?.querySelector(".item-glyph svg")).toBeTruthy();
    expect(line?.querySelector('[data-testid="avatar-avery"]')).toBeNull();
    expect(who()).toHaveTextContent("Feishu");
  });

  it("is a delegation for a subagent's prompt", () => {
    renderSession({ ...coral[0], surface: "other", lineage: { parentId: "sess-main" }, acceptsTurns: false });
    expect(who()).toHaveTextContent("delegation");
  });
});

describe("An agent's markdown, and a human's literal words", () => {
  const renderMessage = (role: "user" | "assistant", text: string) => {
    const id = role === "user" ? "u-md" : "a-md";
    render(
      <SessionDetail
        session={{ ...fennel[0], items: [{ id, role, text, at: NOW.toISOString() }] }}
        now={NOW}
        onDecide={vi.fn()}
        onSend={vi.fn()}
      />,
    );
    return screen.getByTestId(`item-${id}`).querySelector(".bubble") as HTMLElement;
  };

  it("renders emphasis, code and a safe link — and never turns raw HTML into markup", () => {
    const text = [
      "**fixed** the [docs](https://example.com/doc) and [bad](javascript:alert(1)).",
      "",
      "<img src=x onerror=alert(1)>",
      "",
      "```bash",
      "echo hi",
      "```",
    ].join("\n");
    const bubble = renderMessage("assistant", text);
    expect(bubble.querySelector("strong")).toHaveTextContent("fixed");
    const links = bubble.querySelectorAll("a");
    expect(links).toHaveLength(1);
    expect(links[0]).toHaveAttribute("href", "https://example.com/doc");
    expect(links[0]).toHaveAttribute("rel", "noopener noreferrer");
    expect(links[0]).toHaveAttribute("target", "_blank");
    // the dangerous things are visible words, not elements
    expect(bubble.querySelector("script")).toBeNull();
    expect(bubble.querySelector("img")).toBeNull();
    expect(bubble.textContent).toContain("<img src=x onerror=alert(1)>");
    expect(bubble.textContent).toContain("[bad](javascript:alert(1))");
    expect(bubble.querySelector("pre code")).toHaveTextContent("echo hi");
  });

  it("renders a GFM table as a table, with safe cells and its own scroll box", () => {
    const text = [
      "| | v0.4 | v0.5 |",
      "|---|---|---|",
      "| side wall / floor | 5 / 7 | **8 / 8** |",
      "| notes | <script>alert(1)</script> | [spec](https://example.com) |",
    ].join("\n");
    const bubble = renderMessage("assistant", text);
    const wrap = bubble.querySelector(".md-table-wrap");
    const table = bubble.querySelector("table.md-table");
    expect(wrap).toBeTruthy();
    expect(table).toBeTruthy();
    expect(table!.querySelectorAll("thead th")).toHaveLength(3);
    expect(table!.querySelectorAll("tbody tr")).toHaveLength(2);
    expect(table!.querySelector("strong")).toHaveTextContent("8 / 8");
    // raw HTML in a cell stays words, never an element
    expect(table!.querySelector("script")).toBeNull();
    expect(table!.textContent).toContain("<script>alert(1)</script>");
    // a safe link survives, and opens away from the window
    const link = table!.querySelector("a")!;
    expect(link).toHaveAttribute("href", "https://example.com/");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  it("shows a human's words exactly as typed, markdown characters included", () => {
    const bubble = renderMessage("user", "**not bold** and `not code`");
    expect(bubble.querySelector("strong")).toBeNull();
    expect(bubble.querySelector("code")).toBeNull();
    expect(bubble.textContent).toBe("**not bold** and `not code`");
  });
});

describe("The composer is a chat field", () => {
  const renderIdle = () => {
    const onSend = vi.fn();
    render(<SessionDetail session={coral[0]} now={NOW} onDecide={vi.fn()} onSend={onSend} />);
    return onSend;
  };

  it("rests as one line, not two", () => {
    // the two-line minimum put the placeholder on the first line and the buttons at the bottom of
    // the second, which read as two misaligned rows (2026-12-08)
    renderIdle();
    expect(screen.getByLabelText("message")).toHaveAttribute("rows", "1");
  });

  it("sends on Enter, and is ready for the next message", async () => {
    const onSend = renderIdle();
    await userEvent.type(screen.getByLabelText("message"), "status of the reindex?{Enter}");
    expect(onSend).toHaveBeenCalledTimes(1);
    expect(onSend).toHaveBeenCalledWith("status of the reindex?");
    expect(screen.getByLabelText("message")).toHaveValue("");
  });

  it("keeps Shift+Enter as a newline, and sends nothing", async () => {
    const onSend = renderIdle();
    await userEvent.type(screen.getByLabelText("message"), "first{Shift>}{Enter}{/Shift}second");
    expect(screen.getByLabelText("message")).toHaveValue("first\nsecond");
    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not send on the Enter that commits an IME composition", () => {
    // the standard reports that Enter as `isComposing`; Safari as keyCode 229
    const onSend = renderIdle();
    const field = screen.getByLabelText("message");
    fireEvent.change(field, { target: { value: "检查" } });
    fireEvent.keyDown(field, { key: "Enter", code: "Enter", isComposing: true });
    fireEvent.change(field, { target: { value: "检查一下" } });
    fireEvent.keyDown(field, { key: "Enter", code: "Enter", keyCode: 229 });
    expect(onSend).not.toHaveBeenCalled();
    // a plain Enter once the composition is over is a send
    fireEvent.keyDown(field, { key: "Enter", code: "Enter" });
    expect(onSend).toHaveBeenCalledWith("检查一下");
  });

  it("grows with what is typed", async () => {
    renderIdle();
    const field = screen.getByLabelText("message") as HTMLTextAreaElement;
    // jsdom has no layout, so the content's height is stated rather than measured
    Object.defineProperty(field, "scrollHeight", { value: 200, configurable: true });
    await userEvent.type(field, "a long note");
    expect(field.style.height).toBe("200px");
  });

  it("still sends from the button, which names itself for assistive tech", async () => {
    const onSend = renderIdle();
    await userEvent.type(screen.getByLabelText("message"), "and the fans?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    expect(onSend).toHaveBeenCalledWith("and the fans?");
  });
});

describe("A portrait replaces the monogram", () => {
  it("renders the agent's own image in the same box, and the monogram without one", () => {
    const { container, rerender } = render(<Avatar name="Coral" seed="coral" hue={288} image="/api/agents/coral/avatar" />);
    const img = container.querySelector(".avatar img");
    expect(img).toHaveAttribute("src", "/api/agents/coral/avatar");
    expect(img).toHaveAttribute("alt", "");
    // the monogram is the fallback until the portrait has loaded, never an empty disc
    expect(container.querySelector(".avatar")).toHaveTextContent("C");
    fireEvent.load(img as HTMLElement);
    expect(container.querySelector(".avatar img")).toHaveClass("is-loaded");
    expect(container.querySelector(".avatar")).toHaveTextContent("");
    // re-rendering with the same portrait must not clear a load that raced ahead of an effect
    rerender(<Avatar name="Coral" seed="coral" hue={288} image="/api/agents/coral/avatar" />);
    expect(container.querySelector(".avatar img")).toHaveClass("is-loaded");

    rerender(<Avatar name="Coral" seed="coral" hue={288} />);
    expect(container.querySelector(".avatar img")).toBeNull();
    expect(container.querySelector(".avatar")).toHaveTextContent("C");
  });

  it("falls back to the monogram when the portrait cannot load", () => {
    // a stored copy can go missing; a broken image icon inside the disc is worse than the monogram
    const { container } = render(<Avatar name="Coral" seed="coral" hue={288} image="/api/agents/coral/avatar" />);
    fireEvent.error(container.querySelector(".avatar img") as HTMLElement);
    expect(container.querySelector(".avatar img")).toBeNull();
    expect(container.querySelector(".avatar")).toHaveTextContent("C");
  });
});

describe("How a runtime is read is visible where its data is", () => {
  const withRead = (agent: Agent, readVia?: string, implementation?: "plugin" | "cli" | "file"): Agent => ({
    ...agent,
    runtimes: agent.runtimes.map((runtime) => ({ ...runtime, implementation, readVia })),
  });
  const renderIdentity = (agent: Agent) =>
    render(
      <SessionDetail
        session={fennel[0]}
        agent={agent}
        runtime={agent.runtimes[0]}
        now={fixtureNow}
        onDecide={vi.fn()}
        onSend={vi.fn()}
      />,
    );

  it("says nothing when a plugin answered — silence is the good path", () => {
    renderIdentity(withRead(agents[0]));
    expect(screen.queryByTestId("runtime-source")).toBeNull();
  });

  it("names how a fallback is read, in the fallback's own word", () => {
    // the connector names its read ("log", "SQL", "cli"); the window never guesses one from the kind
    renderIdentity(withRead(agents[0], "log", "file"));
    expect(screen.getByTestId("runtime-source")).toHaveTextContent("via log");
    renderIdentity(withRead(agents[0], "SQL", "file"));
    expect(screen.getAllByTestId("runtime-source")[1]).toHaveTextContent("via SQL");
    renderIdentity(withRead(agents[0], "cli", "cli"));
    expect(screen.getAllByTestId("runtime-source")[2]).toHaveTextContent("via cli");
  });

  it("does not invent a word from implementation alone", () => {
    // a bridge that only knows its fallback has no honest word to show until it names one
    renderIdentity(withRead(agents[0], undefined, "file"));
    expect(screen.queryByTestId("runtime-source")).toBeNull();
  });
});

describe("A new session is offered where the harness can make one, and nowhere else", () => {
  const tree = (over: Partial<Parameters<typeof AgentTree>[0]> = {}) =>
    render(
      <AgentTree
        agents={agents}
        sessions={fixtureSessions}
        attention={{}}
        expanded={new Set(["fennel", "coral"])}
        onToggle={noop}
        onSelect={noop}
        onCreate={vi.fn()}
        now={NOW}
        {...over}
      />,
    );

  it("is a + in an agent row whose runtime advertised it, and asks that runtime", async () => {
    const onCreate = vi.fn();
    tree({ onCreate });
    expect(screen.getByTestId("new-session-fennel")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "new session — Fennel" })).toBeInTheDocument();
    // aerie has no way to make a session: no +, and nothing disabled standing in for it
    expect(screen.queryByTestId("new-session-coral")).toBeNull();
    await userEvent.click(screen.getByTestId("new-session-fennel"));
    expect(onCreate).toHaveBeenCalledWith("fennel", "dsh-agent-host:9207");
  });

  it("is not offered when the connector has no way to ask", () => {
    render(<AgentTree agents={agents} sessions={fixtureSessions} attention={{}} expanded={new Set(["fennel"])} onToggle={noop} onSelect={noop} now={NOW} />);
    expect(screen.queryByTestId("new-session-fennel")).toBeNull();
  });

  it("is not a session: the sessions list holds sessions only", () => {
    tree();
    const list = screen.getByRole("list", { name: "sessions — Fennel" });
    expect(within(list).queryByTestId("new-session-fennel")).toBeNull();
    expect(screen.getByTestId("new-session-fennel")).toBeInTheDocument();
  });

  it("is still there when a group has nothing in it, beside the empty sentence", () => {
    tree({ expanded: new Set(["willow"]), sessions: { ...fixtureSessions, "willow/dsh-agent-host:9205": [] } });
    expect(screen.getByTestId("new-session-willow")).toBeInTheDocument();
    expect(screen.getByTestId("no-sessions-willow")).toBeInTheDocument();
  });

  it("waits for the harness after one click", () => {
    tree({ expanded: new Set(["fennel"]), creating: "fennel/dsh-agent-host:9207" });
    const plus = screen.getByTestId("new-session-fennel");
    expect(plus).toBeDisabled();
    expect(plus).toHaveAttribute("aria-busy", "true");
  });

  it("names the runtime when an agent runs in more than one place", () => {
    const twinned: Agent[] = [
      {
        id: "coral",
        name: "Coral",
        runtimes: [
          { id: "aerie-main", kind: "aerie", host: "aerie-host", instance: "coral", endpoint: ":8443", reachable: true, capabilities: caps },
          { id: "dsh-1", kind: "dsh", host: "agent-host", instance: "coral", endpoint: ":9201", reachable: true, capabilities: { ...caps, createSession: true } },
        ],
      },
    ];
    tree({ agents: twinned, sessions: {}, expanded: new Set(["coral"]) });
    expect(screen.getByRole("button", { name: "new session — Coral" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: /new session/ })).toHaveLength(1);
  });
});


describe("AgentPage — the whole agent on one page", () => {
  const pageAgent = agents.find((agent) => agent.id === "coral")!;
  const page = (over: Partial<Parameters<typeof AgentPage>[0]> = {}) =>
    render(<AgentPage agent={pageAgent} agents={agents} sessions={fixtureSessions} now={NOW} onOpenSession={vi.fn()} onBack={vi.fn()} {...over} />);

  it("shows the identity, harness, models and computed state, with open sessions only", () => {
    page();
    const root = screen.getByTestId("agent-page");
    expect(root).toHaveTextContent("Coral");
    expect(root).toHaveTextContent("aerie · coral");
    expect(root).toHaveTextContent("anthropic/claude-opus-4.6");
    expect(screen.getByTestId("agent-state")).toHaveTextContent("needs attention");
    expect(screen.getByTestId("agent-state").querySelector(".status-badge")).toBeTruthy();
    expect(screen.getByTestId("agent-session-sess-main")).toBeInTheDocument();
    // a finished task is closed, so the default list does not carry it
    expect(screen.queryByTestId("agent-session-task-done")).toBeNull();
  });

  it("stops offering the add control when the list is full", () => {
    const full = Array.from({ length: 12 }, (_, index) => `t${index}`);
    page({ agent: { ...pageAgent, tags: full, canTag: true }, onTagsChange: vi.fn() });
    expect(screen.queryByTestId("add-tag")).toBeNull();
    expect(screen.getByTestId("agent-page")).toHaveTextContent("12 tags at most");
  });

  it("says loading, not no sessions, while a runtime's list has not arrived", () => {
    const sessions = { ...fixtureSessions };
    delete sessions["coral/aerie-main"];
    page({ sessions });
    expect(screen.getByTestId("agent-sessions-loading")).toHaveTextContent("loading sessions");
    expect(screen.queryByText("no sessions yet")).toBeNull();
  });

  it("marks a card with something new in it", () => {
    page({ unread: { [readKey("coral", "aerie-main", "sess-main")]: { fresh: true, count: 1 } } });
    const card = screen.getByTestId("agent-session-sess-main");
    expect(card.querySelector(".agent-session-title")).toHaveClass("is-unread");
    expect(within(card).getByTestId("unread-sess-main")).toHaveTextContent("1");
  });

  it("marks a failed turn in the list and the computed status", () => {
    const failed = {
      ...coral[0],
      status: "idle",
      lastError: { message: "Insufficient Balance", code: "QUOTA", at: NOW.toISOString() },
    };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [failed] } });
    const card = screen.getByTestId("agent-session-sess-main");
    expect(card).toHaveTextContent("turn failed");
    expect(card).toHaveClass("needs-attention", "is-failed");
    expect(screen.getByTestId("agent-state")).toHaveTextContent("needs attention");
  });

  it("does not count a closed failed session as needing attention", async () => {
    const failed = {
      ...coral[0],
      id: "sess-closed-fail",
      status: "idle",
      closed: true,
      lastError: { message: "Insufficient Balance", code: "QUOTA", at: NOW.toISOString() },
    };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [failed] } });
    expect(screen.getByTestId("agent-page")).not.toHaveTextContent(/need you/);
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    expect(screen.getByTestId("agent-session-sess-closed-fail")).not.toHaveClass("needs-attention");
  });

  it("filters to open sessions that need attention, including internal work", async () => {
    const base = coral[0];
    const failed = {
      ...base,
      id: "sess-failed",
      title: "failed chat",
      status: "idle",
      lastError: { message: "boom", at: NOW.toISOString() },
    };
    const calm = { ...base, id: "sess-calm", title: "calm chat", status: "idle" };
    const closedFailed = {
      ...base,
      id: "sess-closed-failed",
      title: "closed failed",
      status: "idle",
      closed: true,
      lastError: { message: "boom", at: NOW.toISOString() },
    };
    const internalFailed = {
      ...base,
      id: "sess-internal-failed",
      title: "internal failed",
      status: "idle",
      surface: "other" as const,
      acceptsTurns: false,
      lastError: { message: "boom", at: NOW.toISOString() },
    };
    page({
      sessions: { ...fixtureSessions, "coral/aerie-main": [failed, calm, closedFailed, internalFailed] },
    });

    const filter = screen.getByRole("switch", { name: "needs attention (2)" });
    expect(screen.getByTestId("agent-session-sess-failed")).toHaveClass("needs-attention");
    expect(screen.getByTestId("agent-session-sess-calm")).not.toHaveClass("needs-attention");
    expect(screen.queryByTestId("agent-session-sess-closed-failed")).toBeNull();
    expect(screen.queryByTestId("agent-session-sess-internal-failed")).toBeNull();

    await userEvent.click(filter);
    expect(screen.getByTestId("agent-session-sess-failed")).toBeInTheDocument();
    expect(screen.getByTestId("agent-session-sess-internal-failed")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-session-sess-calm")).toBeNull();
    expect(screen.queryByTestId("agent-session-sess-closed-failed")).toBeNull();
  });

  it("shows the intimate word in the meta line instead of a badge over the avatar", () => {
    page({
      privateSessions: { [readKey("coral", "aerie-main", "sess-main")]: "intimate" },
    });
    const card = screen.getByTestId("agent-session-sess-main");
    expect(card.querySelector(".private-badge")).toBeNull();
    const label = within(card).getByTestId("agent-session-private-sess-main");
    expect(label).toHaveTextContent("intimate");
    expect(card.querySelector(".agent-session-meta")).toContainElement(label);
  });

  it("offers a pin toggle beside each session card, not inside it", async () => {
    const target = coral.find((session) => session.id === "sess-main")!;
    const other = coral.find((session) => session.id === "task-ci")!;
    const targetScope = readKey("coral", "aerie-main", target.id);
    const onTogglePin = vi.fn();
    const onOpenSession = vi.fn();
    page({ onTogglePin, onOpenSession, pinnedScopes: [targetScope] });

    const card = screen.getByTestId(`agent-session-${target.id}`);
    const pin = screen.getByTestId(`agent-session-pin-${target.id}`);
    expect(card).not.toContainElement(pin);
    expect(pin).toHaveAttribute("aria-pressed", "true");
    expect(pin).toHaveAccessibleName(`pin ${target.title}`);
    expect(pin).toHaveAttribute("title", "Unpin from the top of the rail");
    await userEvent.click(pin);
    expect(onTogglePin).toHaveBeenCalledWith("aerie-main", target.id);
    expect(onOpenSession).not.toHaveBeenCalled();

    const otherPin = screen.getByTestId(`agent-session-pin-${other.id}`);
    expect(otherPin).toHaveAttribute("aria-pressed", "false");
    expect(otherPin).toHaveAccessibleName(`pin ${other.title}`);
    await userEvent.click(otherPin);
    expect(onTogglePin).toHaveBeenLastCalledWith("aerie-main", other.id);
  });

  it("offers an icon-only close toggle beside each session card, not inside it", async () => {
    const target = coral.find((session) => session.id === "sess-main")!;
    const onToggleClosed = vi.fn(async () => true);
    const onOpenSession = vi.fn();
    page({ onToggleClosed, onOpenSession });

    const card = screen.getByTestId(`agent-session-${target.id}`);
    const close = screen.getByTestId(`agent-session-close-${target.id}`);
    expect(card).not.toContainElement(close);
    expect(close).toHaveAccessibleName(`close ${target.title}`);
    expect(close).toHaveTextContent("");
    expect(close.querySelector("svg")).toBeTruthy();
    await userEvent.click(close);
    expect(onToggleClosed).toHaveBeenCalledWith("aerie-main", target.id, true);
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("offers unclose for a closed chat and blocks closing while running", async () => {
    const closed = { ...coral[0], id: "sess-closed", title: "closed chat", closed: true };
    const running = { ...coral[0], id: "sess-running", title: "running chat", status: "running" as const };
    const onToggleClosed = vi.fn(async () => true);
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [closed, running] }, onToggleClosed });
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    const reopen = screen.getByTestId("agent-session-close-sess-closed");
    expect(reopen).toHaveAccessibleName("unclose closed chat");
    expect(reopen).toHaveAttribute("title", "Reopen this session in the rail");
    await userEvent.click(reopen);
    expect(onToggleClosed).toHaveBeenCalledWith("aerie-main", "sess-closed", false);
    const blocked = screen.getByTestId("agent-session-close-sess-running");
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAttribute("title", "Finish or stop the turn first");
  });

  it("shows the agent's tags as words, and offers no controls to a viewer", () => {
    page({ agent: { ...pageAgent, tags: ["infra", "media"], canTag: false }, onTagsChange: vi.fn() });
    const group = screen.getByTestId("agent-tags");
    expect(group).toHaveTextContent("infra");
    expect(group).toHaveTextContent("media");
    expect(within(group).queryByRole("button", { name: /remove tag/ })).toBeNull();
    expect(within(group).queryByTestId("add-tag")).toBeNull();
  });

  it("adds and removes tags for the person the bridge says may manage them", async () => {
    const onTagsChange = vi.fn(async () => undefined);
    page({ agent: { ...pageAgent, tags: ["infra"], canTag: true }, onTagsChange });
    await userEvent.click(screen.getByTestId("add-tag"));
    await userEvent.type(screen.getByLabelText("add tag"), "media{Enter}");
    expect(onTagsChange).toHaveBeenLastCalledWith(["infra", "media"]);

    // a separate list, because the page is a view of the agent it was given
    render(
      <AgentPage
        agent={{ ...pageAgent, tags: ["infra", "media"], canTag: true }}
        agents={agents}
        sessions={fixtureSessions}
        now={NOW}
        onOpenSession={vi.fn()}
        onBack={vi.fn()}
        onTagsChange={onTagsChange}
      />,
    );
    await userEvent.click(screen.getAllByRole("button", { name: "remove tag infra" }).at(-1)!);
    expect(onTagsChange).toHaveBeenLastCalledWith(["media"]);
  });

  it("says no tags plainly, and stops at twelve", () => {
    page({ agent: { ...pageAgent, tags: [], canTag: true }, onTagsChange: vi.fn() });
    expect(screen.getByTestId("agent-tags")).toHaveTextContent("no tags");
    expect(screen.getByTestId("add-tag")).toBeInTheDocument();
  });

  it("shows the harness's refusal and leaves the list as it was", async () => {
    const onTagsChange = vi.fn(async () => {
      throw new Error("this agent does not grant admin");
    });
    page({ agent: { ...pageAgent, tags: ["infra"], canTag: true }, onTagsChange });
    await userEvent.click(screen.getByRole("button", { name: "remove tag infra" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("this agent does not grant admin");
    // the page still shows the tag it was given; App is what rolls its state back
    expect(screen.getByTestId("agent-tags")).toHaveTextContent("infra");
  });

  it("shares the rail's age and keeps the source word on the card", () => {
    const surfaced = { ...coral[0], surface: "aviary" as const };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [surfaced] } });
    const card = screen.getByTestId("agent-session-sess-main");
    expect(card).toHaveClass("agent-session-card");
    expect(card.querySelector("time")).toHaveTextContent("29m ago");
    expect(card.querySelector("time")).toHaveAttribute("datetime", surfaced.updatedAt);
    expect(within(card).getByTestId("source-aviary")).toHaveClass("is-writable");
  });

  it("gives the dream lane one card: the agent and a moon, no human", async () => {
    const onOpenSession = vi.fn();
    const dream: Session = {
      ...coral[0],
      id: "sess-dream",
      title: "dreaming",
      primary: false,
      surface: "dreaming",
      acceptsTurns: false,
    };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [dream, ...coral] }, onOpenSession });
    const card = screen.getByTestId("agent-session-sess-dream");
    expect(card).toHaveAttribute("data-kind", "dreaming");
    expect(card).toHaveTextContent("dreaming");
    expect(within(card).getByTestId("avatar-coral")).toBeInTheDocument();
    expect(within(card).queryByTestId("avatar-avery")).toBeNull();
    expect(card.querySelector(".card-glyph svg")).toBeTruthy();
    expect(card).toHaveTextContent("nightly");
    expect(card.querySelector(".agent-session-kind.is-lane")).toHaveTextContent("nightly");
    // one card, first: a place, not one more chat
    expect(screen.getAllByTestId(/^agent-session-/)[0]).toBe(card);
    await userEvent.click(card);
    expect(onOpenSession).toHaveBeenCalledWith("aerie-main", "sess-dream");
  });

  it("puts the human and the agent on a user card", () => {
    const user = { ...coral[0], surface: "aviary" as const };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [user] } });
    const card = screen.getByTestId("agent-session-sess-main");
    expect(card).toHaveAttribute("data-kind", "user");
    expect(within(card).getByTestId("avatar-avery")).toBeInTheDocument();
    expect(within(card).getByTestId("avatar-coral")).toBeInTheDocument();
  });

  it("gives a peer a2a card both agents' avatars, and keeps a delegation behind internal", async () => {
    const peer = {
      ...coral[0],
      id: "sess-peer",
      title: "from willow",
      primary: false,
      surface: "a2a" as const,
      peer: { id: "willow" },
      acceptsTurns: false,
    };
    const sub = {
      ...coral[0],
      id: "sess-sub",
      title: "Body-study vision QA",
      primary: false,
      surface: "other" as const,
      acceptsTurns: false,
      lineage: { parentId: "sess-main" },
    };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [peer, sub] } });
    const peerCard = screen.getByTestId("agent-session-sess-peer");
    expect(peerCard).toHaveAttribute("data-kind", "a2a");
    expect(within(peerCard).getByTestId("avatar-willow")).toBeInTheDocument();
    expect(within(peerCard).getByTestId("avatar-coral")).toBeInTheDocument();
    expect(peerCard).toHaveTextContent("peer");
    // the source word names the peer once; a second kind label saying "peer" only muddied the line
    expect(peerCard.querySelector(".agent-session-meta")?.textContent?.match(/peer/g)).toHaveLength(1);
    // a delegation is work INSIDE its parent user session, not a conversation between two agents
    expect(screen.queryByTestId("agent-session-sess-sub")).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "internal" }));
    const subCard = screen.getByTestId("agent-session-sess-sub");
    expect(subCard).toHaveAttribute("data-kind", "system");
    expect(within(subCard).getAllByTestId(/^avatar-/)).toHaveLength(1);
    expect(subCard.querySelector(".card-glyph svg")).toBeTruthy();
    expect(subCard).toHaveTextContent("delegation");
  });

  it("keeps scheduled work behind the internal toggle", async () => {
    const system = {
      ...coral[0],
      id: "sess-system",
      title: "scheduled work",
      primary: false,
      surface: "other" as const,
      acceptsTurns: false,
    };
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [system] } });
    expect(screen.queryByTestId("agent-session-sess-system")).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: "internal" }));
    const card = screen.getByTestId("agent-session-sess-system");
    expect(card).toHaveAttribute("data-kind", "system");
  });

  it("keeps an agent-closed chat on the page, behind the closed toggle", async () => {
    page({ sessions: { ...fixtureSessions, "coral/aerie-main": [{ ...coral[0], status: "idle", closed: true }] } });
    expect(screen.queryByTestId("agent-session-sess-main")).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    const card = screen.getByTestId("agent-session-sess-main");
    expect(card).toBeInTheDocument();
    expect(card).toHaveTextContent("closed");
  });

  it("reveals closed sessions on request and searches what is on screen", async () => {
    page();
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    expect(screen.getByTestId("agent-session-task-done")).toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("search sessions"), "backup");
    expect(screen.getByTestId("agent-session-task-done")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-session-sess-main")).toBeNull();
  });

  it("opens a session card and has a way back", async () => {
    const onOpenSession = vi.fn();
    const onBack = vi.fn();
    page({ onOpenSession, onBack });
    await userEvent.click(screen.getByTestId("agent-session-sess-main"));
    expect(onOpenSession).toHaveBeenCalledWith("aerie-main", "sess-main");
    await userEvent.click(screen.getByRole("button", { name: "back" }));
    expect(onBack).toHaveBeenCalled();
  });
});

describe("A session made a moment ago", () => {
  const blank: Session = {
    id: "new-1",
    title: "",
    primary: false,
    acceptsTurns: true,
    origin: "session",
    status: "idle",
    items: [],
    artifacts: [],
    approvals: [],
    createdAt: NOW.toISOString(),
    asOf: NOW.toISOString(),
  };
  const renderBlank = (props: Partial<Parameters<typeof SessionDetail>[0]> = {}) =>
    render(<SessionDetail session={blank} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} {...props} />);

  it("is called untitled until the harness names it — never by its id", () => {
    renderBlank();
    const header = screen.getByTestId("session-header");
    expect(header).toHaveTextContent("(untitled session)");
    expect(header.querySelector("h2")).toHaveClass("is-untitled");
    expect(header).not.toHaveTextContent("new-1");
  });

  it("reads as an invitation, not as a connector that cannot show a transcript", () => {
    renderBlank();
    const empty = screen.getByTestId("no-transcript");
    expect(empty.querySelector(".empty-illustration")).toBeTruthy();
    expect(empty).toHaveTextContent("a new conversation");
  });

  it("still blames the connector when nothing can be sent into it", () => {
    renderBlank({ blockedReason: "dsh on agent-host is unreachable — nothing here is live" });
    expect(screen.getByTestId("no-transcript")).toHaveTextContent("no way to read one yet");
  });

  it("puts the cursor straight into the field", () => {
    renderBlank({ autoFocus: true });
    expect(screen.getByLabelText("message")).toHaveFocus();
  });
});

describe("A transcript read that has not landed", () => {
  const base: Session = { ...fennel[0], items: [], asOf: NOW.toISOString() };
  const draw = (over: Partial<Parameters<typeof SessionDetail>[0]> = {}) =>
    render(<SessionDetail session={base} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} {...over} />);

  it("reads as loading, not as an empty conversation", () => {
    draw({ transcript: { loading: true } });
    expect(screen.getByTestId("transcript-loading")).toHaveTextContent("reading the transcript");
    expect(screen.queryByTestId("no-transcript")).toBeNull();
  });

  it("shows the failure and a retry instead of claiming there is no history", async () => {
    const onRetry = vi.fn();
    draw({ transcript: { loading: false, error: "503 Service Unavailable", onRetry } });
    expect(screen.getByTestId("transcript-error")).toHaveTextContent("could not read this transcript — 503");
    expect(screen.queryByTestId("no-transcript")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("still calls a loaded empty session an invitation", () => {
    draw({ transcript: { loading: false } });
    const empty = screen.getByTestId("no-transcript");
    expect(empty.querySelector(".empty-illustration")).toBeTruthy();
    expect(empty).toHaveTextContent("a new conversation");
  });

  it("does not show a stale list as a stale transcript while the read is in flight", () => {
    const stale = { ...base, asOf: new Date(NOW.getTime() - 120_000).toISOString() };
    const props = { session: stale, now: NOW, onDecide: vi.fn(), onSend: vi.fn() };
    const { rerender } = render(<SessionDetail {...props} transcript={{ loading: true }} />);
    expect(screen.queryByTestId("stale-banner")).toBeNull();
    rerender(<SessionDetail {...props} transcript={{ loading: false }} />);
    expect(screen.getByTestId("stale-banner")).toBeInTheDocument();
  });
});

describe("A turn the status calls idle may still be thinking", () => {
  const draw = (session: Session) =>
    render(<SessionDetail session={session} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} />);
  const tail = (at: string): Session => ({
    ...fennel[0],
    status: "idle",
    items: [
      { id: "u", role: "user", text: "check", at },
      { id: "t", role: "tool", text: "", at, tool: { name: "bash", state: "end", summary: "exit 0" } },
    ],
  });

  it("keeps the thinking bubble while a recent tool row has no answer", () => {
    draw(tail(NOW.toISOString()));
    expect(screen.getByTestId("thinking")).toHaveTextContent("thinking");
    expect(screen.getByTestId("session-status")).toHaveTextContent("thinking");
  });

  it("says working while a background task outlives the turn", () => {
    const busy: Session = {
      ...tail(NOW.toISOString()),
      items: [...tail(NOW.toISOString()).items, { id: "a", role: "assistant", text: "rendering", at: NOW.toISOString() }],
      progress: [{ id: "t1", label: "render", state: "active", at: NOW.toISOString(), updatedAt: NOW.toISOString() }],
    };
    draw(busy);
    expect(screen.getByTestId("session-status")).toHaveTextContent("working");
    expect(screen.queryByTestId("thinking")).toBeNull();
  });

  it("hides it as soon as the assistant line is the tail", () => {
    const answered: Session = {
      ...tail(NOW.toISOString()),
      items: [...tail(NOW.toISOString()).items, { id: "a", role: "assistant", text: "done", at: NOW.toISOString() }],
    };
    draw(answered);
    expect(screen.queryByTestId("thinking")).toBeNull();
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
  });

  it("does not spin an old tool tail", () => {
    draw(tail(new Date(NOW.getTime() - TURN_TAIL_GRACE_MS - 1).toISOString()));
    expect(screen.queryByTestId("thinking")).toBeNull();
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
  });

  it("does not spin a failed session", () => {
    draw({ ...tail(NOW.toISOString()), status: "failed" });
    expect(screen.queryByTestId("thinking")).toBeNull();
    expect(screen.getByTestId("session-status")).toHaveTextContent("failed");
  });
});

describe("The transcript follows its tail", () => {
  const blank: Session = {
    id: "s",
    title: "talk",
    primary: false,
    acceptsTurns: true,
    origin: "session",
    items: [],
    artifacts: [],
    approvals: [],
    createdAt: NOW.toISOString(),
    asOf: NOW.toISOString(),
  };
  const line = (n: number, over: Partial<SessionItem> = {}): SessionItem => ({
    id: `i-${n}`,
    role: n % 2 ? "user" : "assistant",
    text: `line ${n}`,
    at: NOW.toISOString(),
    ...over,
  });
  const talk = (count: number, last: Partial<SessionItem> = {}): Session => ({
    ...blank,
    items: Array.from({ length: count }, (_, i) => line(i + 1, i + 1 === count ? last : {})),
  });
  const draw = (session: Session) => <SessionDetail session={session} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} />;
  const body = () => document.querySelector(".detail-body") as HTMLElement;
  /** jsdom has no layout: the scroll metrics are stated, the way a browser would measure them */
  const measure = (scrollHeight: number) => {
    Object.defineProperty(body(), "scrollHeight", { configurable: true, get: () => scrollHeight });
    Object.defineProperty(body(), "clientHeight", { configurable: true, get: () => 200 });
  };

  it("opens at the latest line, once the transcript has landed", () => {
    // the pane is up before the read is: the rows arrive, and the view goes to their end
    const { rerender } = render(draw(talk(0)));
    measure(1000);
    rerender(draw(talk(6)));
    expect(body().scrollTop).toBe(1000);
  });

  it("keeps a reader who is at the end there, as lines arrive", () => {
    const { rerender } = render(draw(talk(0)));
    measure(1000);
    rerender(draw(talk(6)));
    expect(body().scrollTop).toBe(1000);
    rerender(draw(talk(7)));
    expect(body().scrollTop).toBe(1000);
    measure(1400);
    rerender(draw(talk(8)));
    expect(body().scrollTop).toBe(1400);
  });

  it("leaves a reader who has scrolled up alone", () => {
    const { rerender } = render(draw(talk(0)));
    measure(1000);
    rerender(draw(talk(6)));
    body().scrollTop = 100;
    fireEvent.scroll(body());
    measure(1400);
    rerender(draw(talk(8)));
    expect(body().scrollTop).toBe(100);
  });

  it("brings them back for a message of their own", () => {
    const { rerender } = render(draw(talk(0)));
    measure(1000);
    rerender(draw(talk(6)));
    body().scrollTop = 100;
    fireEvent.scroll(body());
    measure(1400);
    rerender(draw(talk(7, { id: "local-1", role: "user" })));
    expect(body().scrollTop).toBe(1400);
  });

  it("offers the way back to the latest line when the reader has scrolled up", () => {
    // a response that lands while the reader is above the end is not pulled into view; the pill above
    // the composer is where they find it (2026-12-08)
    const { rerender } = render(draw(talk(0)));
    measure(1000);
    rerender(draw(talk(6)));
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    body().scrollTop = 100;
    fireEvent.scroll(body());
    fireEvent.click(screen.getByTestId("jump-to-latest"));
    expect(body().scrollTop).toBe(1000);
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("hides the jump when the content shrinks back under the reader", () => {
    // the thinking bubble is content too: when it goes and the pane fits, the pill must not lie
    const { rerender } = render(draw({ ...talk(6), status: "running" }));
    measure(1000);
    body().scrollTop = 100;
    fireEvent.scroll(body());
    expect(screen.getByTestId("jump-to-latest")).toBeInTheDocument();
    measure(300);
    rerender(draw({ ...talk(6), status: "idle" }));
    expect(screen.queryByTestId("jump-to-latest")).toBeNull();
  });

  it("keeps the reader at the tail when the pane itself changes size", () => {
    // the composer grows with a long message, the work pills expand, the content panel opens: the
    // transcript's own box shrinks with no line arriving and no scroll event. The reader who was at
    // the end is still at the end; the one who was above it keeps their pill.
    class FakeResizeObserver {
      static callbacks: ResizeObserverCallback[] = [];
      constructor(callback: ResizeObserverCallback) {
        FakeResizeObserver.callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      render(draw(talk(6)));
      measure(1000);
      // 800 = the bottom of a 1000 px transcript in a 200 px pane
      body().scrollTop = 800;
      fireEvent.scroll(body());
      expect(screen.queryByTestId("jump-to-latest")).toBeNull();
      // the composer took 100 px: the bottom is now further down, and no scroll happened
      Object.defineProperty(body(), "clientHeight", { configurable: true, get: () => 100 });
      act(() => {
        for (const callback of FakeResizeObserver.callbacks) callback([], {} as ResizeObserver);
      });
      expect(body().scrollTop).toBe(1000);
      expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("offers the way back when the pane grows and the reader is left above it", () => {
    class FakeResizeObserver {
      static callbacks: ResizeObserverCallback[] = [];
      constructor(callback: ResizeObserverCallback) {
        FakeResizeObserver.callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    try {
      render(draw(talk(6)));
      measure(1000);
      body().scrollTop = 700;
      fireEvent.scroll(body());
      expect(screen.getByTestId("jump-to-latest")).toBeInTheDocument();
      // the pills collapsed: the pane is taller, the same scroll position is now at the end
      Object.defineProperty(body(), "clientHeight", { configurable: true, get: () => 300 });
      act(() => {
        for (const callback of FakeResizeObserver.callbacks) callback([], {} as ResizeObserver);
      });
      expect(screen.queryByTestId("jump-to-latest")).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("says a page is being read, and keeps the button with the reason when it fails", () => {
    const onLoadEarlier = vi.fn();
    const props = { now: NOW, onDecide: vi.fn(), onSend: vi.fn(), onLoadEarlier };
    const session: Session = { ...talk(6), hasMore: true, cursor: "50" };
    const { rerender } = render(<SessionDetail session={session} {...props} loadingEarlier />);
    expect(screen.getByRole("button", { name: "reading earlier history…" })).toBeDisabled();
    rerender(<SessionDetail session={session} {...props} historyError="could not read earlier history — 503" />);
    expect(screen.getByRole("alert")).toHaveTextContent("could not read earlier history");
    expect(screen.getByRole("button", { name: "load earlier history" })).toBeEnabled();
  });

  it("loads the page above without moving the line the reader was on", () => {
    const onLoadEarlier = vi.fn();
    const page = (session: Session, loading = false) => (
      <SessionDetail session={session} now={NOW} onDecide={vi.fn()} onSend={vi.fn()} onLoadEarlier={onLoadEarlier} loadingEarlier={loading} />
    );
    const { rerender } = render(page({ ...talk(6), hasMore: true, cursor: "50" }));
    measure(1000);
    body().scrollTop = 100;
    fireEvent.scroll(body());
    fireEvent.click(screen.getByRole("button", { name: "load earlier history" }));
    expect(onLoadEarlier).toHaveBeenCalledTimes(1);
    // the older page is put in above: the content grows, so the scroll grows with it
    measure(1600);
    rerender(page({ ...talk(8), hasMore: false }));
    expect(body().scrollTop).toBe(700);
    // and the end of the history offers no page that does not exist
    expect(screen.queryByRole("button", { name: "load earlier history" })).toBeNull();
  });
});

describe("AgentPage — hub A2A threads in the one session list", () => {
  const pageAgent = agents.find((agent) => agent.id === "coral")!;
  const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();
  const hubThread = (over: Partial<HubThreadSummary> = {}): HubThreadSummary => ({
    id: "thr_avatar",
    createdAt: at(-10),
    updatedAt: at(-5),
    metadata: { purpose: "avatar" },
    participants: [
      { kind: "agent", id: "coral", name: "Coral" },
      { kind: "agent", id: "willow", name: "Willow" },
    ],
    latestRequest: {
      id: "req_1",
      requester: { kind: "agent", id: "willow" },
      target: { kind: "agent", id: "coral" },
      state: "completed",
    },
    messageCount: 2,
    ...over,
  });
  const page = (over: Partial<Parameters<typeof AgentPage>[0]> = {}) =>
    render(
      <AgentPage
        agent={pageAgent}
        agents={agents}
        sessions={fixtureSessions}
        now={NOW}
        onOpenSession={vi.fn()}
        onOpenThread={vi.fn()}
        onBack={vi.fn()}
        {...over}
      />,
    );

  it("shows an unlinked agent-only thread as a peer row and opens it through onOpenThread", async () => {
    const onOpenThread = vi.fn();
    const onOpenSession = vi.fn();
    page({ threads: [hubThread()], onOpenThread, onOpenSession });
    const card = screen.getByTestId("agent-thread-thr_avatar");
    expect(card).toHaveAttribute("data-kind", "a2a");
    expect(card).toHaveAttribute("data-thread", "true");
    expect(card).toHaveTextContent("avatar");
    expect(card).toHaveTextContent("completed");
    expect(card).toHaveTextContent("peer");
    expect(within(card).getByTestId("source-a2a")).toHaveTextContent("peer");
    expect(within(card).getByTestId("avatar-willow")).toBeInTheDocument();
    expect(within(card).getByTestId("avatar-coral")).toBeInTheDocument();
    await userEvent.click(card);
    expect(onOpenThread).toHaveBeenCalledWith("thr_avatar");
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it("does not repeat a thread that a harness session already represents", async () => {
    const onOpenSession = vi.fn();
    const linked: Session = {
      ...coral[0],
      id: "a2a-willow-coral",
      surface: "a2a",
      acceptsTurns: false,
      peer: { id: "willow" },
      threadId: "thr_linked",
    };
    page({
      sessions: { ...fixtureSessions, "coral/aerie-main": [linked] },
      threads: [hubThread({ id: "thr_linked" }), hubThread({ id: "thr_other", metadata: { purpose: "fleet" } })],
      onOpenSession,
    });
    expect(screen.getByTestId("agent-session-a2a-willow-coral")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-thread-thr_linked")).toBeNull();
    expect(screen.getByTestId("agent-thread-thr_other")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("agent-session-a2a-willow-coral"));
    expect(onOpenSession).toHaveBeenCalledWith("aerie-main", "a2a-willow-coral");
  });

  it("does not repeat a thread represented by an older plugin's pair session (no threadId yet)", () => {
    const legacy: Session = {
      ...coral[0],
      id: "a2a-willow-coral-avatar",
      title: "from willow · avatar",
      surface: "a2a",
      acceptsTurns: false,
      peer: { id: "willow" },
    };
    page({
      agent: agents.find((agent) => agent.id === "coral")!,
      sessions: { ...fixtureSessions, "coral/aerie-main": [legacy] },
      threads: [hubThread({ id: "thr_avatar", metadata: { purpose: "avatar" } }), hubThread({ id: "thr_other", metadata: { purpose: "fleet" } })],
    });
    expect(screen.getByTestId("agent-session-a2a-willow-coral-avatar")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-thread-thr_avatar")).toBeNull();
    expect(screen.getByTestId("agent-thread-thr_other")).toBeInTheDocument();
  });

  it("keeps person threads and threads the agent is not in off its page", () => {
    page({
      threads: [
        hubThread({ id: "thr_person", participants: [{ kind: "agent", id: "coral", name: "Coral" }, { kind: "human", id: "avery" }] }),
        hubThread({ id: "thr_elsewhere", participants: [{ kind: "agent", id: "willow", name: "Willow" }, { kind: "agent", id: "hazel", name: "Hazel" }] }),
        hubThread({ id: "thr_mine" }),
      ],
    });
    expect(screen.getByTestId("agent-thread-thr_mine")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-thread-thr_person")).toBeNull();
    expect(screen.queryByTestId("agent-thread-thr_elsewhere")).toBeNull();
  });

  it("puts hub threads through the same search and counts as the harness sessions", async () => {
    page({ threads: [hubThread({ id: "thr_zebra", metadata: { purpose: "zebra migration" } })] });
    expect(screen.getByTestId("agent-thread-thr_zebra")).toHaveTextContent("zebra migration");
    // previous page's open count was 3 fixture rows + 1 hub row (the finished task is closed and hidden)
    expect(screen.getByTestId("agent-page").querySelector(".agent-summary")).toHaveTextContent(/4 open/);
    await userEvent.type(screen.getByLabelText("search sessions"), "zebra");
    expect(screen.getByTestId("agent-thread-thr_zebra")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-session-sess-main")).toBeNull();
  });

  it("says when hub threads are loading or failed, with a retry, and says nothing when none are offered", async () => {
    const onRetryThreads = vi.fn();
    const view = page({ threads: [], threadsLoading: true, onRetryThreads });
    expect(screen.getByTestId("agent-threads-status")).toHaveTextContent("reading hub threads…");
    view.rerender(
      <AgentPage
        agent={pageAgent}
        agents={agents}
        sessions={fixtureSessions}
        now={NOW}
        onOpenSession={vi.fn()}
        onOpenThread={vi.fn()}
        onBack={vi.fn()}
        threads={[]}
        threadsError="hub is down"
        onRetryThreads={onRetryThreads}
      />,
    );
    expect(screen.getByTestId("agent-threads-status")).toHaveTextContent("could not read hub threads — hub is down");
    await userEvent.click(screen.getByRole("button", { name: "try again" }));
    expect(onRetryThreads).toHaveBeenCalled();
    // Without the admin thread list (non-admin, older bridge) the page is exactly as before.
    view.rerender(
      <AgentPage agent={pageAgent} agents={agents} sessions={fixtureSessions} now={NOW} onOpenSession={vi.fn()} onBack={vi.fn()} />,
    );
    expect(screen.queryByTestId("agent-threads-status")).toBeNull();
  });
});
