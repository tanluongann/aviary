import { describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { DEFAULT_USER } from "../src/lib/identity";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fleetCacheKey, writeFleetCache } from "../src/lib/fleetCache";
import { writeTranscriptCache } from "../src/lib/transcriptCache";
import { writeContentStore } from "../src/lib/contentStore";
import { readKey } from "../src/lib/unread";
import { readPinnedSessions, readPrivacyMode, readSessionSensitivity, writePinnedSessions, writePrivacyMode } from "../src/lib/prefs";
import { setViewport, setWindowFront } from "./setup";
import { agents, fixtureNow, fixtureSessions, pushedArtifacts } from "./fixtures/canonical";
import type { Agent, Artifact, Connector, Session, SessionItem } from "../src/types";

const NOW = fixtureNow;
const renderApp = (connector: Connector = new FakeConnector()) => render(<App connector={connector} now={NOW} />);
const group = (agent: string) => screen.getByRole("list", { name: `sessions — ${agent}` });

describe("App — one tree, one reading pane, end to end against fixtures", () => {
  it("opens with the first agent's group open and its newest session in the reading pane", async () => {
    renderApp();
    expect(await screen.findByRole("navigation", { name: "agents" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("agent-fennel").querySelector("button")).toHaveAttribute("aria-expanded", "true"),
    );
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeInTheDocument());
    expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure");
    // the other agents are closed: their sessions are not in the tree at all
    expect(screen.queryByTestId("session-sess-main")).toBeNull();
  });

  it("names the harness and instance on the agent row, so one column still answers 'which harness'", async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId("agent-fennel")).toHaveTextContent("dsh · fennel"));
    expect(screen.getByTestId("agent-coral")).toHaveTextContent("aerie · coral");
  });

  it("names the agent and the harness in the reading pane header, above the session title", async () => {
    renderApp();
    const identity = await screen.findByTestId("session-agent");
    expect(identity).toHaveTextContent("Fennel");
    expect(identity).toHaveTextContent("dsh · fennel");
    expect(within(identity).getByTestId("avatar-fennel")).toBeInTheDocument();
    // and the session is named right below it, in the same header
    expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure");
  });

  it("expands another agent and keeps its primary session pinned first", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    await waitFor(() => expect(screen.getByTestId("session-sess-main")).toBeInTheDocument());
    const rows = within(group("Coral")).getAllByRole("button");
    expect(rows[0]).toHaveTextContent("main");
    expect(screen.getByTestId("session-task-ci")).toHaveTextContent("task");
    expect(screen.getByTestId("attention-coral")).toHaveTextContent("1");
  });

  it("collapses a group again and takes its sessions out of the tree", async () => {
    renderApp();
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    await screen.findByTestId("session-sess-main");
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    await waitFor(() => expect(screen.queryByTestId("session-sess-main")).toBeNull());
    expect(screen.getByTestId("agent-coral").querySelector("button")).toHaveAttribute("aria-expanded", "false");
  });

  it("surfaces an unreachable runtime as a banner in the reading pane, composer off", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByRole("button", { name: /^Hazel/ }));
    await userEvent.click(within(group("Hazel")).getAllByRole("button")[0]);
    await waitFor(() =>
      expect(screen.getByTestId("unreachable-banner")).toHaveTextContent("dsh on agent-host is unreachable"),
    );
    expect(screen.getAllByTestId("stale-banner").length).toBeGreaterThan(0);
    // SPEC §5.4: an unreachable harness turns the composer off, and says which harness
    expect(screen.getByTestId("composer-reason")).toHaveTextContent("dsh on agent-host is unreachable");
  });

  it("adds a sent message to the transcript and marks the session running", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    // the idle DSH conversation, not the running one the app opened on
    await userEvent.click(await screen.findByTestId("session-sess-0001"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage"));
    await userEvent.type(screen.getByLabelText("message"), "and the NVMe?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByText("and the NVMe?")).toBeInTheDocument());
    // the turn it starts is running, and the composer stays open for the next message
    expect(screen.queryByTestId("composer-reason")).toBeNull();
    expect(screen.getByLabelText("message")).toBeEnabled();
  });

  it("lets you steer a running turn", async () => {
    const send = vi.fn(async () => true);
    renderApp(new FakeConnector(undefined, undefined, 0, send));
    await screen.findByRole("navigation", { name: "agents" });
    // the app opens on the running session
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText("message"), "check the NVMe first");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByText("check the NVMe first")).toBeInTheDocument());
    // delivered as a steer, not as a new turn, and nothing claims it failed
    expect(send).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.any(String), "check the NVMe first", "steer");
    expect(screen.queryByText("not delivered")).toBeNull();
  });

  it("stops a running turn from the header and follows the status back to idle", async () => {
    render(<App connector={new FakeConnector()} now={NOW} timing={{ pollMs: 40, settleMs: 100, clockTickMs: 1000 }} />);
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "stop the running turn" }));
    await waitFor(() => expect(screen.queryByTestId("thinking")).toBeNull());
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
  });

  it("keeps the approval card when the harness refuses the decision", async () => {
    // a decision that vanishes looks like the agent was told; only a taken decision removes the card
    const refusing: Connector = {
      listAgents: () => import("./fixtures/canonical").then((m) => m.agents),
      listSessions: (agentId, runtimeId) =>
        import("./fixtures/canonical").then((m) => {
          const all = m.fixtureSessions[`${agentId}/${runtimeId}`] ?? [];
          return all;
        }),
      getSession: async (agentId, runtimeId, id) => {
        const m = await import("./fixtures/canonical");
        const found = (m.fixtureSessions[`${agentId}/${runtimeId}`] ?? []).find((s) => s.id === id);
        if (!found) throw new Error("no such session");
        return found;
      },
      decideApproval: vi.fn(async () => false),
    };
    renderApp(refusing);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-task-overdue"));
    const card = await screen.findByRole("group", { name: /approval Allow reindex/ });
    await userEvent.click(within(card).getByRole("button", { name: "approve" }));
    await waitFor(() => expect(refusing.decideApproval).toHaveBeenCalled());
    // one tick for the promise to settle: the card is still there because the harness said no
    expect(screen.getByRole("group", { name: /approval Allow reindex/ })).toBeInTheDocument();
  });

  it("removes an approval card once decided", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-task-overdue"));
    const card = await screen.findByRole("group", { name: /approval Allow reindex/ });
    await userEvent.click(within(card).getByRole("button", { name: "approve" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: /approval Allow reindex/ })).toBeNull());
  });

  it("renders a connector failure as an alert rather than a blank tree", async () => {
    const broken: Connector = {
      listAgents: () => Promise.reject(new Error("connector down")),
      listSessions: () => Promise.resolve([]),
      getSession: () => Promise.reject(new Error("nope")),
      decideApproval: () => Promise.resolve(true),
    };
    renderApp(broken);
    expect(await screen.findByRole("alert")).toHaveTextContent("connector down");
  });

  it("does not ask a harness for a capability it does not have", async () => {
    // DSH advertises approvals: false — no approval UI may render for it, even if data appears
    const empty: Agent[] = [
      {
        id: "fennel",
        name: "Fennel",
        runtimes: [
          {
            id: "r1",
            kind: "dsh",
            host: "agent-host",
            instance: "fennel",
            endpoint: "127.0.0.1:9207",
            reachable: true,
            capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: true, streaming: "poll" },
          },
        ],
      },
    ];
    const session: Session = {
      id: "s",
      title: "chat",
      primary: false,
      acceptsTurns: true,
      origin: "session",
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: NOW.toISOString(),
      asOf: NOW.toISOString(),
    };
    renderApp(new FakeConnector(empty, { "fennel/r1": [session] }));
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeInTheDocument());
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.queryByRole("button", { name: "model history" })).toBeNull();
  });
});

describe("FakeConnector implements the connector contract", () => {
  const c = new FakeConnector();

  it("lists agents", async () => {
    const list = await c.listAgents();
    expect(list.map((a) => a.id)).toEqual(["fennel", "willow", "grove", "juniper", "maple", "coral", "hazel"]);
  });

  it("scopes sessions per (agent, runtime)", async () => {
    expect(await c.listSessions("coral", "aerie-main")).toHaveLength(4);
    expect(await c.listSessions("fennel", "dsh-agent-host:9207")).toHaveLength(2);
    expect(await c.listSessions("nobody", "nothing")).toEqual([]);
  });

  it("returns a session by id and throws for an unknown one", async () => {
    const s = await c.getSession("fennel", "dsh-agent-host:9207", "sess-0001");
    expect(s.title).toContain("Release triage");
    await expect(c.getSession("fennel", "dsh-agent-host:9207", "nope")).rejects.toThrow(/not found/);
  });

  it("accepts an approval decision, and says it was taken", async () => {
    // not `undefined`: a decision is a delivery, and the UI keeps the card when it is refused
    await expect(c.decideApproval?.("ap-1", "approve")).resolves.toBe(true);
  });
});

describe("The conversation's colour and the scheme", () => {
  const chat = () => document.querySelector(".right") as HTMLElement;
  const RUNNING = "sess-0002"; // Fennel's newest, opened on load
  const IDLE = "sess-0001";

  it("opens a session on its agent's default colour", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(chat().style.getPropertyValue("--chat-hue")).toBe("165")); // Fennel
    expect(chat()).toHaveClass("is-tinted");
    // opening a group does not re-point the reader; opening one of its sessions does
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    expect(chat().style.getPropertyValue("--chat-hue")).toBe("165");
    await userEvent.click(await screen.findByTestId("session-sess-main"));
    await waitFor(() => expect(chat().style.getPropertyValue("--chat-hue")).toBe("288"));
  });

  it("lets the human set the colour of this session only, and remembers it per session", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("content-toggle"));
    await screen.findByTestId("content-home");
    await userEvent.click(screen.getByTestId("colour-trigger"));
    await userEvent.click(screen.getByTestId("swatch-90"));
    await waitFor(() => expect(chat().style.getPropertyValue("--chat-hue")).toBe("90"));
    const runningScope = readKey("fennel", "dsh-agent-host:9207", RUNNING);
    expect(window.localStorage.getItem(`aviary.user.avery.chat.s.${runningScope}`)).toBe("90");

    // the avatar belongs to the agent: a recoloured conversation never repaints it
    const tree = screen.getByRole("navigation", { name: "agents" });
    expect(within(tree).getByTestId("avatar-fennel").style.getPropertyValue("--avatar-hue")).toBe("165");

    // a sibling session of the same agent is untouched
    await userEvent.click(screen.getByTestId(`session-${IDLE}`));
    await waitFor(() => expect(chat().style.getPropertyValue("--chat-hue")).toBe("165"));
  });

  it("hands the colour back to the agent's default", async () => {
    const runningScope = readKey("fennel", "dsh-agent-host:9207", RUNNING);
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("content-toggle"));
    await screen.findByTestId("content-home");
    await userEvent.click(screen.getByTestId("colour-trigger"));
    await userEvent.click(screen.getByTestId("swatch-225"));
    await waitFor(() => expect(chat().style.getPropertyValue("--chat-hue")).toBe("225"));
    // the picker stays in place while trying colours on
    await userEvent.click(screen.getByRole("button", { name: /use the agent's 165/ }));
    await waitFor(() => expect(chat().style.getPropertyValue("--chat-hue")).toBe("165"));
    expect(window.localStorage.getItem(`aviary.user.avery.chat.s.${runningScope}`)).toBeNull();
  });

  it("has no tint at all when neither the session nor the agent declares a colour", async () => {
    const bare: Agent[] = [
      {
        id: "ada",
        name: "Ada Lovelace",
        runtimes: [
          {
            id: "r1",
            kind: "dsh",
            host: "agent-host",
            instance: "ada",
            endpoint: "127.0.0.1:9000",
            reachable: true,
            capabilities: { sessions: true, primarySession: false, tasks: false, approvals: false, artifacts: false, modelSwitch: false, streaming: "poll" },
          },
        ],
      },
    ];
    const one: Session = {
      id: "s",
      title: "chat",
      primary: false,
      acceptsTurns: true,
      origin: "session",
      items: [],
      artifacts: [],
      approvals: [],
      createdAt: NOW.toISOString(),
      asOf: NOW.toISOString(),
    };
    renderApp(new FakeConnector(bare, { "ada/r1": [one] }));
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeInTheDocument());
    expect(chat()).not.toHaveClass("is-tinted");
    // but the monogram still has an identity, derived from the agent id (tree row and header)
    const [avatar] = screen.getAllByTestId("avatar-ada");
    expect(avatar.style.getPropertyValue("--avatar-hue")).not.toBe("");
  });

  it("switches the palette and writes it to the document", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    expect(document.documentElement.dataset.theme).toBe("dark");
    await userEvent.click(screen.getByTestId("scheme-toggle"));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("light"));
    expect(window.localStorage.getItem("aviary.user.avery.scheme")).toBe("light");
  });
});

describe("The window remembers what it was showing", () => {  it("reopens on the same agent and session after a reload", async () => {
    const view = renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-sess-main"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    view.unmount();

    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    // her group is open on the memory, and the row is the selected one
    expect(screen.getByTestId("agent-coral").querySelector("button")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("session-sess-main")).toHaveAttribute("aria-current", "true");
    expect(window.localStorage.getItem("aviary.user.avery.selection")).toContain("sess-main");
  });

  it("falls back to the first agent when the remembered one has retired", async () => {
    window.localStorage.setItem("aviary.selection", JSON.stringify({ agentId: "dusk", runtimeId: "openclaw-agent-host:9231", sessionId: "oc-1" }));
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
  });

  it("opens the remembered agent's first session when that session is gone", async () => {
    window.localStorage.setItem("aviary.selection", JSON.stringify({ agentId: "coral", runtimeId: "aerie-main", sessionId: "gone" }));
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
  });

  it("ignores a corrupted preference rather than failing to open", async () => {
    window.localStorage.setItem("aviary.selection", "{ not json");
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
  });
});

describe("A group opened while the tree is still loading", () => {
  it("stays open when the first read lands", async () => {
    // the load effect used to replace the expanded set with the agent it chose; a click during the
    // first fetch was silently undone when the sessions arrived (found live, 2026-12-07)
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const base = new FakeConnector();
    const slow: Connector = {
      listAgents: () => base.listAgents(),
      listSessions: async (agentId, runtimeId) => {
        await gate;
        return base.listSessions(agentId, runtimeId);
      },
      getSession: (agentId, runtimeId, sessionId) => base.getSession(agentId, runtimeId, sessionId),
    };
    renderApp(slow);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    release();
    await waitFor(() => expect(screen.getByTestId("session-sess-main")).toBeInTheDocument());
    expect(screen.getByTestId("agent-coral").querySelector("button")).toHaveAttribute("aria-expanded", "true");
  });
});

describe("Appearance settings and the panel width", () => {
  const openSettings = async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("open-settings"));
    return screen.getByTestId("settings");
  };

  it("sets the theme from the settings page and remembers it", async () => {
    await openSettings();
    await userEvent.click(screen.getByTestId("scheme-dark"));
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(window.localStorage.getItem("aviary.user.avery.scheme")).toBe("dark");
  });

  it("scales the type, and the whole app follows one multiplier", async () => {
    await openSettings();
    expect(document.documentElement.style.getPropertyValue("--scale")).toBe("1");
    await userEvent.click(screen.getByTestId("scale-lg"));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--scale")).toBe("1.1"));
    expect(window.localStorage.getItem("aviary.user.avery.typeScale")).toBe("lg");
    await userEvent.click(screen.getByTestId("scale-sm"));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--scale")).toBe("0.92"));
  });

  it("sets the app accent hue, and hands it back to the default", async () => {
    await openSettings();
    await userEvent.click(screen.getByTestId("accent-270"));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--accent-hue")).toBe("270"));
    expect(window.localStorage.getItem("aviary.user.avery.accentHue")).toBe("270");
    await userEvent.click(screen.getByTestId("accent-default"));
    await waitFor(() => expect(document.documentElement.style.getPropertyValue("--accent-hue")).toBe(""));
    expect(window.localStorage.getItem("aviary.user.avery.accentHue")).toBeNull();
  });

  it("closes back to the conversation", async () => {
    await openSettings();
    await userEvent.click(screen.getByTestId("settings-close"));
    await waitFor(() => expect(screen.queryByTestId("settings")).toBeNull());
    expect(screen.getByTestId("session-detail")).toBeInTheDocument();
  });

  it("lets the keyboard resize the tree, and remembers the width", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    const handle = screen.getByTestId("rail-resizer");
    expect(handle).toHaveAttribute("aria-valuenow", "336");
    handle.focus();
    await userEvent.keyboard("{ArrowRight}{ArrowRight}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "368"));
    expect(window.localStorage.getItem("aviary.user.avery.railWidth")).toBe("368");
    // and it cannot be dragged into nothing
    await userEvent.keyboard("{Home}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "336"));
  });
});

describe("A harness that cannot steer", () => {
  it("is sent a turn, and the field does not promise a steer", async () => {
    const send = vi.fn(async () => true);
    const noSteer: Agent[] = agents.map((agent) =>
      agent.id === "fennel"
        ? { ...agent, runtimes: agent.runtimes.map((r) => ({ ...r, capabilities: { ...r.capabilities, steering: false } })) }
        : agent,
    );
    render(<App connector={new FakeConnector(noSteer, undefined, 0, send)} now={NOW} />);
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    // the placeholder stops promising a steer
    expect(screen.getByLabelText("message")).toHaveAttribute("placeholder", "message…");
    await userEvent.type(screen.getByLabelText("message"), "and check the fans");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(send).toHaveBeenCalled());
    expect(send).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.any(String), "and check the fans", "turn");
  });
});

describe("Delivery is a fact, not a hope", () => {
  it("says 'not delivered' when the harness refuses the message", async () => {
    const send = vi.fn(async () => false);
    renderApp(new FakeConnector(undefined, undefined, 0, send));
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText("message"), "check the NVMe first");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByText("not delivered")).toBeInTheDocument());
    // the line stays on screen: a refused message must not vanish
    expect(screen.getByText("check the NVMe first")).toBeInTheDocument();
  });

  it("sends a refused line again, and lets it go when the harness takes it", async () => {
    let refuse = true;
    const send = vi.fn(async () => (refuse ? false : true));
    renderApp(new FakeConnector(undefined, undefined, 0, send));
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText("message"), "check the NVMe first");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await screen.findByText("not delivered");

    refuse = false;
    await userEvent.click(screen.getByRole("button", { name: "send the message again" }));
    await waitFor(() => expect(screen.queryByText("not delivered")).toBeNull());
    expect(send).toHaveBeenCalledTimes(2);
    expect(screen.getByText("check the NVMe first")).toBeInTheDocument();
  });

  it("takes a refused line back without sending it", async () => {
    const send = vi.fn(async () => false);
    renderApp(new FakeConnector(undefined, undefined, 0, send));
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await userEvent.type(screen.getByLabelText("message"), "check the NVMe first");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await screen.findByText("not delivered");

    await userEvent.click(screen.getByRole("button", { name: "take back the undelivered message" }));
    await waitFor(() => expect(screen.queryByText("check the NVMe first")).toBeNull());
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("Focusing, then thinking", () => {
  const openIdleCoral = async (send: ReturnType<typeof vi.fn>) => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    renderApp(new FakeConnector(undefined, undefined, 0, send as never));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
  };

  it("says focusing until the bridge acknowledges the line, then thinking", async () => {
    let release!: (value: boolean | "turn" | "steer") => void;
    const send = vi.fn(
      () =>
        new Promise<boolean | "turn" | "steer">((resolve) => {
          release = resolve;
        }),
    );
    await openIdleCoral(send);
    await userEvent.type(screen.getByLabelText("message"), "status?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));

    // the line is on screen and the POST is in flight: the client is focusing, not the harness thinking
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("focusing"));
    expect(screen.getByTestId("session-sess-main")).toHaveTextContent("focusing");
    expect(screen.queryByTestId("thinking")).toBeNull();

    release(true);
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("thinking"));
    expect(screen.getByTestId("session-sess-main")).toHaveTextContent("thinking");
    expect(screen.getByTestId("thinking")).toBeInTheDocument();
  });

  it("keeps a session's focusing when another session is selected — status does not follow the selection", async () => {
    let release!: (value: boolean | "turn" | "steer") => void;
    const send = vi.fn(
      () =>
        new Promise<boolean | "turn" | "steer">((resolve) => {
          release = resolve;
        }),
    );
    const A = "sess-0001"; // idle
    const B = "sess-0002"; // running, a background turn
    window.history.replaceState(null, "", `/?agent=fennel&runtime=dsh-agent-host:9207&session=${A}`);
    render(<App connector={new FakeConnector(undefined, undefined, 0, send as never)} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage"));
    await userEvent.type(screen.getByLabelText("message"), "status?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId(`session-${A}`)).toHaveTextContent("focusing"));
    expect(screen.getByTestId("agent-status-fennel")).toHaveTextContent("focusing");

    // the other session is selected: A keeps its own state, and the earliest phase wins for the agent
    await userEvent.click(screen.getByTestId(`session-${B}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
    expect(screen.getByTestId(`session-${B}`)).toHaveTextContent("thinking");
    expect(screen.getByTestId(`session-${A}`)).toHaveTextContent("focusing");
    expect(screen.getByTestId("agent-status-fennel")).toHaveTextContent("focusing");

    release(true);
    await waitFor(() => expect(screen.getByTestId(`session-${A}`)).toHaveTextContent("thinking"));
    expect(screen.getByTestId(`session-${A}`)).not.toHaveTextContent("focusing");
    expect(screen.getByTestId("agent-status-fennel")).toHaveTextContent("thinking");
  });

  it("shows focusing for a steer while the message is being sent, then thinking", async () => {
    let release!: (value: boolean | "turn" | "steer") => void;
    const send = vi.fn(
      () =>
        new Promise<boolean | "turn" | "steer">((resolve) => {
          release = resolve;
        }),
    );
    const B = "sess-0002";
    window.history.replaceState(null, "", `/?agent=fennel&runtime=dsh-agent-host:9207&session=${B}`);
    render(<App connector={new FakeConnector(undefined, undefined, 0, send as never)} now={NOW} />);
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
    expect(screen.getByTestId("session-status")).toHaveTextContent("thinking");

    await userEvent.type(screen.getByLabelText("message"), "steer?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("focusing"));
    expect(screen.getByTestId(`session-${B}`)).toHaveTextContent("focusing");
    expect(send).toHaveBeenCalledWith(expect.any(String), expect.any(String), B, "steer?", "steer");

    release("steer");
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("thinking"));
    expect(screen.getByTestId(`session-${B}`)).not.toHaveTextContent("focusing");
  });

  it("keeps focusing until every message being handed over is acknowledged", async () => {
    const resolvers: Array<(value: boolean | "turn" | "steer") => void> = [];
    const send = vi.fn(
      () =>
        new Promise<boolean | "turn" | "steer">((resolve) => {
          resolvers.push(resolve);
        }),
    );
    await openIdleCoral(send);
    await userEvent.type(screen.getByLabelText("message"), "first");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("focusing"));
    await userEvent.type(screen.getByLabelText("message"), "second");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId("session-status")).toHaveTextContent("focusing");

    // the first acknowledgment does not end the second message's hand-over
    resolvers[0](true);
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("focusing"));
    resolvers[1](true);
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("thinking"));
  });

  it("drops focusing when the bridge refuses, leaving the line not delivered", async () => {
    let release!: (value: boolean | "turn" | "steer") => void;
    const send = vi.fn(
      () =>
        new Promise<boolean | "turn" | "steer">((resolve) => {
          release = resolve;
        }),
    );
    await openIdleCoral(send);
    await userEvent.type(screen.getByLabelText("message"), "still there?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("focusing"));

    release(false);
    await screen.findByText("not delivered");
    expect(screen.queryByText("focusing")).toBeNull();
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
    expect(screen.queryByTestId("thinking")).toBeNull();
  });
});

describe("The agent page", () => {
  it("opens from a row's more action, and a session card opens that conversation", async () => {
    render(<App connector={new FakeConnector()} now={NOW} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("agent-more-fennel"));
    const page = screen.getByTestId("agent-page");
    expect(page).toHaveTextContent("Fennel");
    expect(page).toHaveTextContent("dsh · fennel");

    const first = fixtureSessions["fennel/dsh-agent-host:9207"][0];
    await userEvent.click(screen.getByTestId(`agent-session-${first.id}`));
    expect(screen.getByTestId("session-header")).toHaveTextContent(first.title);
    expect(screen.queryByTestId("agent-page")).toBeNull();
  });
});

describe("A connector that lists projections, the way the real bridge does", () => {
  const REPLY = "On it — this is the fixture harness answering.";
  const IDLE = "session-sess-0001";
  // the 5 s refresh and the 10 s settle window, shrunk: a test can live through several of them
  const FAST = { pollMs: 15, settleMs: 90, clockTickMs: 20 };
  type Deliver = (agentId: string, runtimeId: string, sessionId: string, text: string, mode: "turn" | "steer") => Promise<boolean | "turn" | "steer">;
  /** rows without items; a delivered message starts a turn the harness answers after `turnMs` */
  const shaped = (deliver: Deliver = async () => true, turnMs = 60) =>
    new FakeConnector(undefined, undefined, 0, deliver, { projections: true, scripted: true, turnMs });
  const renderShaped = (connector: Connector, now = NOW, timing = FAST) => render(<App connector={connector} now={now} timing={timing} />);
  const openIdle = async () => {
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId(IDLE));
    // the transcript is a second read now, so wait for its first line rather than for the pane
    await screen.findByText("Review your messages");
  };
  const send = async (text: string) => {
    await userEvent.type(screen.getByLabelText("message"), text);
    await userEvent.click(screen.getByRole("button", { name: "send" }));
  };
  /** real time passing while the pane polls: inside act, so each poll's update is part of the test */
  const pause = (ms: number) =>
    act(async () => {
      await new Promise((resolve) => setTimeout(resolve, ms));
    });

  it("keeps the transcript on screen when a message is sent", async () => {
    // rows carry no items here, so the pane must not be showing the row: it is showing the transcript
    renderShaped(shaped(async () => true, 5000));
    await openIdle();
    await send("and the NVMe?");
    await screen.findByText("and the NVMe?");
    expect(screen.getByText("Review your messages")).toBeInTheDocument();
    expect(screen.getByText("Can you move back to deepseek-flash?")).toBeInTheDocument();
    expect(screen.getByTestId("thinking")).toBeInTheDocument();
  });

  it("fetches the reply, and stops reading once the turn has ended", async () => {
    // answer on the first read after the send: this test is about the read loop stopping, not about a
    // fixture timer racing a loaded CI runner
    const connector = shaped(async () => true, 0);
    const reads = vi.spyOn(connector, "getSession");
    renderShaped(connector);
    await openIdle();
    await send("and the NVMe?");
    await screen.findByText(REPLY, {}, { timeout: 10_000 });
    await waitFor(() => expect(screen.queryByTestId("thinking")).toBeNull());
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
    // the settle window is over and no turn is running: the reads hold still
    await pause(150);
    const settled = reads.mock.calls.length;
    await pause(120);
    expect(reads.mock.calls.length).toBe(settled);
  });

  it("reads once more when a turn turns idle before its last assistant line lands", async () => {
    // the live shape (Willow, 2026-12-08): tool rows visible, status idle, and the final message
    // written a moment later. The status-edge read is what fetches it; without it the poll stops.
    const agent = agents[0];
    const runtime = agent.runtimes[0];
    const base = fixtureSessions[`${agent.id}/${runtime.id}`][0];
    const running: Session = {
      ...base,
      status: "running",
      asOf: NOW.toISOString(),
      items: [
        { id: "edge-user", role: "user", text: "what is she doing?", at: NOW.toISOString() },
        { id: "edge-tool", role: "tool", text: "", at: NOW.toISOString(), tool: { name: "bash", state: "start", summary: "working" } },
      ],
    };
    const finished: Session = {
      ...running,
      status: "idle",
      items: [
        ...running.items,
        { id: "edge-reply", role: "assistant", text: "the late reply", at: NOW.toISOString() },
      ],
    };
    let ended = false;
    const connector: Connector = {
      listAgents: async () => agents,
      listSessions: async (agentId, runtimeId) =>
        agentId === agent.id && runtimeId === runtime.id
          ? [{ ...(ended ? finished : running), items: [], artifacts: [] }]
          : [],
      getSession: async () => (ended ? finished : running),
    };
    render(<App connector={connector} now={NOW} timing={{ ...FAST, finalReadMs: 20 }} />);
    await screen.findByTestId("item-edge-user");
    // a turn in progress reads thinking and shows the bubble in the agent's voice
    expect(screen.getByTestId("thinking")).toHaveTextContent("thinking");
    expect(screen.getByTestId("session-status")).toHaveTextContent("thinking");
    ended = true;
    // the status edge is seen on the next poll; the one-shot read carries the line after it
    expect(await screen.findByText("the late reply", undefined, { timeout: 1000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("thinking")).toBeNull());
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
  });

  it("shows the line once the harness has it — not twice", async () => {
    // answer on the first read: this test is about deduplication, not a fixture timer
    renderShaped(shaped(async () => true, 0));
    await openIdle();
    await send("and the NVMe?");
    await screen.findByText(REPLY, {}, { timeout: 10_000 });
    expect(screen.getAllByText("and the NVMe?")).toHaveLength(1);
    // and it is the harness's own line now, in its place before the answer
    const lines = screen.getAllByRole("list", { name: "transcript" })[0].querySelectorAll(".item-user");
    expect(lines[lines.length - 1]).toHaveTextContent("and the NVMe?");
    expect(screen.getByText("and the NVMe?").closest("li")?.querySelector(".item-undelivered")).toBeNull();
  });

  it("keeps a refused message, marked, and does not leave a turn running", async () => {
    renderShaped(shaped(async () => false));
    await openIdle();
    await send("check this");
    await screen.findByText("not delivered");
    expect(screen.getByText("check this")).toBeInTheDocument();
    expect(screen.getByText("Review your messages")).toBeInTheDocument();
    expect(screen.queryByTestId("thinking")).toBeNull();
    expect(screen.getByTestId("session-status")).toHaveTextContent("idle");
  });

  it("says a steer was delivered where the turn already was", async () => {
    renderShaped(shaped(async () => true, 5000));
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await send("check the fans");
    const note = await screen.findByText(/delivered into the running turn/);
    expect(within(note).getByRole("button", { name: "jump to it" })).toBeInTheDocument();
  });

  it("does not call it a steer when the harness had to start a turn", async () => {
    // the turn ended between the read and the send: the connector resends as a turn, and the note must
    // not claim the words landed inside a running turn that was no longer there
    const deliver = vi.fn(async (_a: string, _r: string, _s: string, _t: string, mode: "turn" | "steer") =>
      mode === "steer" ? ("turn" as const) : true,
    );
    renderShaped(shaped(deliver, 5000));
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await send("check the fans");
    await waitFor(() => expect(deliver).toHaveBeenCalledWith(expect.any(String), expect.any(String), expect.any(String), "check the fans", "steer"));
    await pause(100);
    expect(screen.queryByText(/delivered into the running turn/)).toBeNull();
  });

  it("drops the steer note when the turn it went into ends", async () => {
    renderShaped(shaped(async () => true, 400));
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await send("check the fans");
    await screen.findByText(/delivered into the running turn/);
    // the scripted harness answers, the status goes idle, and the note has nothing left to describe
    await waitFor(() => expect(screen.queryByText(/delivered into the running turn/)).toBeNull(), { timeout: 10_000 });
  });

  it("turns the field off on a runtime that can only be read, and says so", async () => {
    const readOnly: Agent[] = agents.map((agent) =>
      agent.id === "fennel"
        ? {
            ...agent,
            runtimes: agent.runtimes.map((r) => ({ ...r, implementation: "file" as const, capabilities: { ...r.capabilities, send: false } })),
          }
        : agent,
    );
    renderApp(new FakeConnector(readOnly));
    await openIdle();
    expect(screen.getByTestId("composer-reason")).toHaveTextContent("dsh on agent-host is read-only from here — nothing can be sent");
    expect(screen.queryByRole("form", { name: "compose" })).toBeNull();
    // it is not unreachable: the transcript is right there
    expect(screen.queryByTestId("unreachable-banner")).toBeNull();
    expect(screen.getByText("Review your messages")).toBeInTheDocument();
  });

  it("reads a runtime served from its log, and offers neither a field nor a new session there", async () => {
    // the fixture fleet's own read-only runtime: reachable, `via log`, `send: false`
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Maple/ }));
    await userEvent.click(await screen.findByTestId("session-sess-0004"));
    expect(await screen.findByText("why did logrotate skip yesterday?")).toBeInTheDocument();
    // the debt is named in the header, as it is on the row
    expect(within(screen.getByTestId("session-header")).getByTestId("runtime-source")).toHaveTextContent("via log");
    expect(screen.getByTestId("composer-reason")).toHaveTextContent("dsh on agent-host is read-only from here — nothing can be sent");
    expect(screen.queryByTestId("unreachable-banner")).toBeNull();
    expect(screen.queryByTestId("new-session-maple")).toBeNull();
  });

  it("stamps a sent line with the wall clock, not with the moment the page was opened", async () => {
    const openedAt = new Date("2020-01-01T00:00:00.000Z");
    renderShaped(shaped(async () => true, 5000), openedAt);
    await openIdle();
    const clock = () => new Date().toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
    const before = clock();
    await send("what time is it?");
    const after = clock();
    const line = screen.getByText("what time is it?").closest("li") as HTMLElement;
    const shown = line.querySelectorAll(".item-meta span")[1];
    expect([before, after]).toContain(shown.textContent);
  });

  it("moves the clock while the window is open", async () => {
    // read five minutes "ahead": every list is five minutes stale until the clock catches up
    const ahead = new Date(Date.now() + 5 * 60_000);
    renderShaped(new FakeConnector(), ahead, { ...FAST, clockTickMs: 150 });
    expect(await screen.findByTestId("stale-banner")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("stale-banner")).toBeNull(), { timeout: 10_000 });
  });
});

describe("Reading history older than the window", () => {
  // the id the connector uses; the tree row's testid is `session-<id>`
  const ID = "sess-0001";
  // these pin the manual path; the background prefetcher has its own test below
  const FAST = { pollMs: 15, settleMs: 90, clockTickMs: 20, prefetchPages: 0 };
  const OLDER = [
    { id: "u-40", role: "user" as const, text: "the oldest question", at: new Date(NOW.getTime() - 60 * 60_000).toISOString() },
    { id: "a-41", role: "assistant" as const, text: "the oldest answer", at: new Date(NOW.getTime() - 59 * 60_000).toISOString() },
  ];
  const MIDDLE = [
    { id: "u-30", role: "user" as const, text: "a middle question", at: new Date(NOW.getTime() - 55 * 60_000).toISOString() },
    { id: "a-31", role: "assistant" as const, text: "a middle answer", at: new Date(NOW.getTime() - 54 * 60_000).toISOString() },
  ];

  it("loads the page before the oldest line, keeps it through a poll, and stops offering more", async () => {
    const connector = new FakeConnector(undefined, undefined, 0, async () => true, { projections: true, scripted: true, turnMs: 5000 });
    const original = connector.getSession.bind(connector);
    const asked: (string | undefined)[] = [];
    connector.getSession = async (agentId: string, runtimeId: string, id: string, cursor?: string) => {
      const full = await original(agentId, runtimeId, id);
      if (id !== ID) return full;
      asked.push(cursor);
      // the newest page is a window of two lines and says there are two pages behind it
      if (cursor === undefined) return { ...full, items: full.items.slice(-2), hasMore: true, cursor: "50" };
      if (cursor === "50") return { ...full, items: MIDDLE, hasMore: true, cursor: "30" };
      // and this one ends the history
      return { ...full, items: OLDER, hasMore: false, cursor: "40" };
    };
    render(<App connector={connector} now={NOW} timing={FAST} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId(`session-${ID}`));
    // the button appears only once the windowed page has landed
    await userEvent.click(await screen.findByRole("button", { name: "load earlier history" }));
    // the window was short: the first line was not in it
    expect(screen.queryByText("Review your messages")).toBeNull();
    expect(await screen.findByText("a middle question")).toBeInTheDocument();
    // one page further back: it must go in front of the page just loaded, not after it
    await userEvent.click(screen.getByRole("button", { name: "load earlier history" }));
    expect(await screen.findByText("the oldest question")).toBeInTheDocument();
    const lines = [...screen.getByRole("list", { name: "transcript" }).querySelectorAll(".item")];
    const order = lines.map((li) => li.textContent ?? "");
    const at = (text: string) => order.findIndex((line) => line.includes(text));
    expect(at("the oldest question")).toBeLessThan(at("a middle question"));
    expect(at("a middle question")).toBeLessThan(at("Can you move back"));
    expect(asked).toEqual([undefined, "50", "30"]);
    // that was the first page: nothing pretends there is more
    expect(screen.queryByRole("button", { name: "load earlier history" })).toBeNull();

    // a poll while the turn runs returns only the newest window; it must not take the older pages away
    await userEvent.type(screen.getByLabelText("message"), "what next?");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByTestId("thinking")).toBeInTheDocument());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
    expect(screen.getByText("the oldest question")).toBeInTheDocument();
    expect(screen.getByText("a middle question")).toBeInTheDocument();
    expect(screen.getByText("Can you move back to deepseek-flash?")).toBeInTheDocument();
  });
});

describe("A transcript that arrives out of order", () => {
  const ID = "sess-0001";
  const FAST = { pollMs: 15, settleMs: 90, clockTickMs: 20, prefetchPages: 0 };

  it("puts older unseen lines from a fresh page before the lines already on screen", async () => {
    const connector = new FakeConnector(undefined, undefined, 0, undefined, { projections: true });
    const original = connector.getSession.bind(connector);
    let includeOlder = false;
    connector.getSession = async (agentId: string, runtimeId: string, sessionId: string) => {
      const full = await original(agentId, runtimeId, sessionId);
      if (sessionId !== ID || !includeOlder) return full;
      const first = full.items[0];
      const older: SessionItem = {
        id: "u-0",
        role: "user",
        text: "an earlier unseen question",
        at: new Date(Date.parse(first.at) - 60_000).toISOString(),
      };
      return { ...full, items: [older, ...full.items] };
    };
    render(<App connector={connector} now={NOW} timing={FAST} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId(`session-${ID}`));
    expect(await screen.findByText("Review your messages")).toBeInTheDocument();
    includeOlder = true;
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(await screen.findByText("an earlier unseen question")).toBeInTheDocument();
    const lines = [...screen.getByRole("list", { name: "transcript" }).querySelectorAll(".item")];
    const order = lines.map((line) => line.textContent ?? "");
    const earlier = order.findIndex((line) => line.includes("an earlier unseen question"));
    const first = order.findIndex((line) => line.includes("Review your messages"));
    expect(earlier).toBeGreaterThanOrEqual(0);
    expect(earlier).toBeLessThan(first);
  });
});

describe("A transcript that has not landed", () => {
  const ID = "sess-0001";
  // the paging tests below drive the manual path; the background prefetcher opts in explicitly
  const FAST = { pollMs: 15, settleMs: 90, clockTickMs: 20, prefetchPages: 0 };
  const full = fixtureSessions["fennel/dsh-agent-host:9207"].find((session) => session.id === ID)!;
  const shaped = () => new FakeConnector(undefined, undefined, 0, undefined, { projections: true });
  const open = async () => {
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId(`session-${ID}`));
  };

  it("shows reading, not nothing, while the first detail read is in flight", async () => {
    const connector = shaped();
    const original = connector.getSession.bind(connector);
    let release: ((session: Session) => void) | undefined;
    connector.getSession = (agentId: string, runtimeId: string, id: string, _cursor?: string) =>
      id === ID
        ? new Promise((resolve) => {
            release = resolve;
          })
        : original(agentId, runtimeId, id);

    render(<App connector={connector} now={NOW} timing={FAST} />);
    await open();
    expect(await screen.findByTestId("transcript-loading")).toHaveTextContent("reading the transcript");
    expect(screen.queryByTestId("no-transcript")).toBeNull();

    await act(async () => release?.({ ...full, items: [], asOf: NOW.toISOString() }));
    await waitFor(() => expect(screen.getByTestId("no-transcript")).toHaveTextContent("a new conversation"));
    expect(screen.queryByTestId("transcript-loading")).toBeNull();
  });

  it("retries a transient read by itself before showing an error", async () => {
    const connector = shaped();
    const original = connector.getSession.bind(connector);
    let attempts = 0;
    connector.getSession = async (agentId: string, runtimeId: string, id: string, _cursor?: string) => {
      if (id !== ID) return original(agentId, runtimeId, id);
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error("503 Service Unavailable"), { status: 503 });
      return { ...full, asOf: NOW.toISOString() };
    };

    render(<App connector={connector} now={NOW} timing={FAST} />);
    await open();
    expect(await screen.findByText("Review your messages", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(screen.queryByTestId("transcript-error")).toBeNull();
    expect(attempts).toBe(2);
  });

  it("shows a failed read with a retry, and the retry lands the history", async () => {
    const connector = shaped();
    const original = connector.getSession.bind(connector);
    let attempts = 0;
    connector.getSession = async (agentId: string, runtimeId: string, id: string, _cursor?: string) => {
      if (id !== ID) return original(agentId, runtimeId, id);
      attempts += 1;
      // a 404 is the answer, not a transient failure: it must not be retried behind the human's back
      if (attempts === 1) throw Object.assign(new Error("404 no such session"), { status: 404 });
      return { ...full, asOf: NOW.toISOString() };
    };

    render(<App connector={connector} now={NOW} timing={FAST} />);
    await open();
    expect(await screen.findByTestId("transcript-error")).toHaveTextContent("could not read this transcript — 404");
    await userEvent.click(screen.getByRole("button", { name: "try again" }));
    expect(await screen.findByText("Review your messages")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("transcript-error")).toBeNull());
    expect(attempts).toBe(2);
  });

  it("uses the detail read, not the older list projection, for transcript freshness", async () => {
    const old = new Date(NOW.getTime() - 120_000).toISOString();
    const connector = shaped();
    const originalList = connector.listSessions.bind(connector);
    const originalDetail = connector.getSession.bind(connector);
    connector.listSessions = async (agentId, runtimeId) =>
      (await originalList(agentId, runtimeId)).map((session) =>
        session.id === ID ? { ...session, asOf: old } : session,
      );
    connector.getSession = async (agentId: string, runtimeId: string, id: string, _cursor?: string) => {
      const session = await originalDetail(agentId, runtimeId, id);
      return id === ID ? { ...session, asOf: NOW.toISOString() } : session;
    };

    render(<App connector={connector} now={NOW} timing={FAST} />);
    await open();
    expect(await screen.findByText("Review your messages")).toBeInTheDocument();
    expect(screen.queryByTestId("stale-banner")).toBeNull();
  });

  it("keeps the earlier-page button and says why the page could not be read", async () => {
    const connector = shaped();
    const original = connector.getSession.bind(connector);
    const middle: SessionItem[] = [
      { id: "u-30", role: "user", text: "a middle question", at: NOW.toISOString() },
      { id: "a-31", role: "assistant", text: "a middle answer", at: NOW.toISOString() },
    ];
    let attempts = 0;
    connector.getSession = async (agentId: string, runtimeId: string, id: string, cursor?: string) => {
      if (id !== ID) return original(agentId, runtimeId, id);
      if (cursor === undefined) {
        const session = await original(agentId, runtimeId, id);
        return { ...session, items: session.items.slice(-2), hasMore: true, cursor: "50" };
      }
      attempts += 1;
      if (attempts === 1) throw new Error("503 Service Unavailable");
      const session = await original(agentId, runtimeId, id);
      return { ...session, items: middle, hasMore: false };
    };

    render(<App connector={connector} now={NOW} timing={FAST} />);
    await open();
    await userEvent.click(await screen.findByRole("button", { name: "load earlier history" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("could not read earlier history");
    expect(screen.getByRole("button", { name: "load earlier history" })).toBeEnabled();
    await userEvent.click(screen.getByRole("button", { name: "load earlier history" }));
    expect(await screen.findByText("a middle question")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("fetches the pages behind the newest one in the background", async () => {
    const middle: SessionItem[] = [
      { id: "u-30", role: "user", text: "a middle question", at: NOW.toISOString() },
      { id: "a-31", role: "assistant", text: "a middle answer", at: NOW.toISOString() },
    ];
    const older: SessionItem[] = [
      { id: "u-40", role: "user", text: "the oldest question", at: NOW.toISOString() },
      { id: "a-41", role: "assistant", text: "the oldest answer", at: NOW.toISOString() },
    ];
    const connector = new FakeConnector(undefined, undefined, 0, async () => true, {
      projections: true,
      scripted: true,
      turnMs: 5000,
    });
    const original = connector.getSession.bind(connector);
    const asked: (string | undefined)[] = [];
    connector.getSession = async (agentId: string, runtimeId: string, id: string, cursor?: string) => {
      const full = await original(agentId, runtimeId, id);
      if (id !== ID) return full;
      asked.push(cursor);
      if (cursor === undefined) return { ...full, items: full.items.slice(-2), hasMore: true, cursor: "50" };
      if (cursor === "50") return { ...full, items: middle, hasMore: true, cursor: "30" };
      return { ...full, items: older, hasMore: false, cursor: "40" };
    };

    render(<App connector={connector} now={NOW} timing={{ ...FAST, prefetchPages: 2, prefetchDelayMs: 20 }} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId(`session-${ID}`));
    // no click: the newest page paints, then the two pages behind it arrive on their own
    expect(await screen.findByText("a middle question", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(await screen.findByText("the oldest question", undefined, { timeout: 3000 })).toBeInTheDocument();
    expect(asked).toEqual([undefined, "50", "30"]);
    expect(screen.queryByRole("button", { name: "load earlier history" })).toBeNull();
  });
});

describe("A fleet on a slow network", () => {
  const KEY = "fennel/dsh-agent-host:9207";
  const CACHED = fixtureSessions[KEY][0];
  const savedSelection = () =>
    window.localStorage.setItem(
      "aviary.user.avery.selection",
      JSON.stringify({ agentId: "fennel", runtimeId: KEY.split("/")[1], sessionId: CACHED.id }),
    );

  it("says loading agents, not an empty rail, before the roster answers", () => {
    const connector: Connector = {
      listAgents: () => new Promise<Agent[]>(() => {}),
      listSessions: () => Promise.resolve([]),
      getSession: () => new Promise<Session>(() => {}),
      decideApproval: async () => true,
    };
    renderApp(connector);
    expect(screen.getByTestId("loading-agents")).toHaveTextContent("loading agents");
    // the loading rail is a named placeholder flock, and the operator still owns the bottom
    expect(document.querySelectorAll(".rail-skeleton-row")).toHaveLength(6);
    const names = [...document.querySelectorAll(".rail-skeleton-name")].map((node) => node.textContent ?? "");
    expect(new Set(names).size).toBe(6);
    expect(screen.getByTestId("loading-agents")).toHaveTextContent("waking the flock");
    expect(screen.getByTestId("rail-user")).toHaveTextContent("Avery Quinn");
    expect(screen.getByTestId("loading-detail")).toHaveTextContent("loading sessions");
    expect(screen.queryByTestId("no-sessions-fennel")).toBeNull();
  });

  it("says loading sessions in an open group, not no sessions, until its list answers", async () => {
    const connector: Connector = {
      listAgents: async () => agents,
      listSessions: () => new Promise<Session[]>(() => {}),
      getSession: () => new Promise<Session>(() => {}),
      decideApproval: async () => true,
    };
    renderApp(connector);
    await userEvent.click(await screen.findByRole("button", { name: /^Fennel/ }));
    expect(await screen.findByTestId("loading-sessions-fennel")).toHaveTextContent("loading sessions");
    expect(screen.queryByTestId("no-sessions-fennel")).toBeNull();
  });

  it("paints the cached fleet, selection and transcript loading before the network answers", () => {
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["fennel"] }, "avery");
    savedSelection();
    const connector: Connector = {
      listAgents: () => new Promise<Agent[]>(() => {}),
      listSessions: () => new Promise<Session[]>(() => {}),
      getSession: () => new Promise<Session>(() => {}),
      decideApproval: async () => true,
    };
    renderApp(connector);
    expect(screen.getByTestId(`session-${CACHED.id}`)).toBeInTheDocument();
    expect(screen.getByTestId("session-header")).toHaveTextContent(CACHED.title);
    expect(screen.getByTestId("transcript-loading")).toHaveTextContent("reading the transcript");
    expect(screen.queryByTestId("loading-agents")).toBeNull();
  });

  it("paints the cached transcript and artifact tab before the detail read answers", async () => {
    const transcript: Session = {
      ...CACHED,
      items: [{ id: "cached-line", role: "user", text: "cached transcript line", at: NOW.toISOString() }],
      artifacts: [
        {
          id: "a-cache",
          kind: "html",
          title: "Cached report",
          html: "<p>cached document</p>",
        },
      ],
    };
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["fennel"] }, "avery");
    writeTranscriptCache({ [CACHED.id]: transcript }, "avery");
    savedSelection();
    writeContentStore(
      {
        open: true,
        sessions: {
          [CACHED.id]: {
            tabs: [{ id: "artifact:a-cache", title: "Cached report", kind: "html" }],
            activeId: "artifact:a-cache",
            closed: [],
          },
        },
      },
      "avery",
    );
    const base = new FakeConnector();
    const connector: Connector = {
      listAgents: () => base.listAgents(),
      listSessions: (agentId, runtimeId) => base.listSessions(agentId, runtimeId),
      getSession: () => new Promise<Session>(() => {}),
    };
    renderApp(connector);
    expect(await screen.findByText("cached transcript line")).toBeInTheDocument();
    const panel = await screen.findByTestId("content-panel");
    expect(within(panel).getByTestId("content-tab-artifact:a-cache")).toHaveTextContent("Cached report");
    // the restored artifact iframe carries the cached document, not a loading frame
    expect(within(panel).getAllByTitle("Cached report").length).toBeGreaterThan(0);
    expect(screen.queryByTestId("transcript-loading")).toBeNull();
  });

  it("opens the saved panel and tab before the session lists answer", async () => {
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["fennel"] }, "avery");
    savedSelection();
    writeContentStore(
      {
        open: true,
        sessions: {
          [CACHED.id]: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
            closed: [],
          },
        },
      },
      "avery",
    );
    const connector: Connector = {
      listAgents: async () => agents,
      listSessions: () => new Promise<Session[]>(() => {}),
      getSession: () => new Promise<Session>(() => {}),
    };
    renderApp(connector);
    const panel = await screen.findByTestId("content-panel");
    expect(within(panel).getByRole("tab", { name: "grafana.example.com" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
  });

  it("warms the rest of the rail after the visible transcript", async () => {
    const connector = new FakeConnector();
    const reads = vi.spyOn(connector, "getSession");
    render(
      <App
        connector={connector}
        now={NOW}
        timing={{ pollMs: 15, settleMs: 90, clockTickMs: 20, warmMs: 30 }}
      />,
    );
    await screen.findByTestId("session-detail");
    // the selected conversation is read first; the next visible Fennel chat is the warm-up
    await waitFor(
      () =>
        expect(reads).toHaveBeenCalledWith(
          "fennel",
          "dsh-agent-host:9207",
          "sess-0001",
        ),
      { timeout: 3000 },
    );
  });

  it("keeps the last known transcript and says a refresh failed", async () => {
    const cached: Session = {
      ...CACHED,
      items: [{ id: "cached-line", role: "assistant", text: "the last known reply", at: NOW.toISOString() }],
    };
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["fennel"] }, "avery");
    writeTranscriptCache({ [CACHED.id]: cached }, "avery");
    savedSelection();
    const connector: Connector = {
      listAgents: async () => agents,
      listSessions: async () => fixtureSessions[KEY],
      getSession: async () => {
        throw new Error("signal timed out");
      },
    };
    renderApp(connector);
    expect(await screen.findByText("the last known reply")).toBeInTheDocument();
    // a timeout is retried twice (600 ms + 1.2 s) before the refresh failure is shown
    const notice = await screen.findByTestId("transcript-refresh-error", undefined, { timeout: 5000 });
    expect(notice).toHaveTextContent("could not refresh this transcript");
    expect(within(notice).getByRole("button", { name: "try again" })).toBeInTheDocument();
  });

  it("keeps the cached session rows when a runtime is unreachable", async () => {
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["fennel"] }, "avery");
    savedSelection();
    const downAgents = agents.map((agent) => ({
      ...agent,
      runtimes: agent.runtimes.map((runtime) => ({ ...runtime, reachable: false })),
    }));
    const connector: Connector = {
      listAgents: async () => downAgents,
      listSessions: async () => {
        throw new Error("this runtime is unreachable");
      },
      getSession: () => new Promise<Session>(() => {}),
    };
    renderApp(connector);
    // the 503 is not an empty agent: the last observation stays on screen and in the cache
    expect(screen.getByTestId(`session-${CACHED.id}`)).toBeInTheDocument();
    expect(screen.queryByTestId("no-sessions-fennel")).toBeNull();
    await waitFor(() => {
      const value = JSON.parse(window.localStorage.getItem(fleetCacheKey("avery")) ?? "{}");
      expect(value.sessions?.[KEY]?.length).toBeGreaterThan(0);
    });
  });

  it("writes the fleet after the first read, with no transcript in it", async () => {
    renderApp();
    await screen.findByTestId("session-detail");
    await waitFor(
      () => {
        const raw = window.localStorage.getItem(fleetCacheKey("avery"));
        expect(raw).toBeTruthy();
        const value = JSON.parse(raw ?? "{}");
        expect(value.version).toBe(1);
        expect(value.agents).toHaveLength(agents.length);
        expect(value.sessions[KEY].length).toBeGreaterThan(0);
        expect(value.expanded).toContain("fennel");
        expect(value.sessions[KEY].every((session: Session) => session.items.length === 0)).toBe(true);
      },
      { timeout: 2500 },
    );
  });

  it("caches the roster and each list before the slowest agent answers", async () => {
    const base = new FakeConnector();
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const connector: Connector = {
      listAgents: () => base.listAgents(),
      listSessions: async (agentId, runtimeId) => {
        if (agentId === "coral") await gate;
        return base.listSessions(agentId, runtimeId);
      },
      getSession: (agentId, runtimeId, sessionId) => base.getSession(agentId, runtimeId, sessionId),
    };
    renderApp(connector);
    await waitFor(
      () => {
        const value = JSON.parse(window.localStorage.getItem(fleetCacheKey("avery")) ?? "{}");
        expect(value.agents).toHaveLength(agents.length);
        expect(value.sessions?.[KEY]?.length).toBeGreaterThan(0);
        // Coral's list is still gated; her absence must not hold the rest out of the cache
        expect(value.sessions?.["coral/aerie-main"]).toBeUndefined();
      },
      { timeout: 3000 },
    );
    release();
    await waitFor(
      () => {
        const value = JSON.parse(window.localStorage.getItem(fleetCacheKey("avery")) ?? "{}");
        expect(value.sessions?.["coral/aerie-main"]?.length).toBeGreaterThan(0);
      },
      { timeout: 3000 },
    );
  });
});

describe("Starting a new session", () => {
  const REPLY = "On it — this is the fixture harness answering.";
  const FAST = { pollMs: 15, settleMs: 90, clockTickMs: 20 };
  const shaped = () => new FakeConnector(undefined, undefined, 0, undefined, { projections: true, scripted: true, turnMs: 60 });
  const renderShaped = (connector: Connector) => render(<App connector={connector} now={NOW} timing={FAST} />);
  const openTree = async () => {
    await screen.findByRole("navigation", { name: "agents" });
  };

  it("is offered exactly where the harness can make one", async () => {
    renderShaped(shaped());
    await openTree();
    expect(screen.getByTestId("new-session-fennel")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    await screen.findByTestId("session-sess-main");
    expect(screen.queryByTestId("new-session-coral")).toBeNull();
  });

  it("makes one, opens it with the field ready, and sends its first words there", async () => {
    const deliver = vi.fn(async () => true);
    // answer on the first read: the send and the new row are the subject, not a fixture timer
    renderShaped(new FakeConnector(undefined, undefined, 0, deliver, { projections: true, scripted: true, turnMs: 0 }));
    await openTree();
    await userEvent.click(screen.getByTestId("new-session-fennel"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("(untitled session)"));
    expect(screen.getByTestId("no-transcript")).toHaveTextContent("a new conversation");
    expect(screen.getByLabelText("message")).toHaveFocus();
    // the tree has the row, and it is the one selected
    expect(screen.getByTestId("session-new-1")).toHaveAttribute("aria-current", "true");
    await userEvent.type(screen.getByLabelText("message"), "first words");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(deliver).toHaveBeenCalled());
    expect(deliver).toHaveBeenCalledWith("fennel", "dsh-agent-host:9207", "new-1", "first words", "turn");
    await screen.findByText(REPLY, {}, { timeout: 10_000 });
  });

  it("keeps the row of a session the connector has not listed yet", async () => {
    // answer on the first read: the unlisted row is the subject, not a fixture timer
    const base = new FakeConnector(undefined, undefined, 0, undefined, {
      projections: true,
      scripted: true,
      turnMs: 0,
    });
    const behind: Connector = {
      listAgents: () => base.listAgents(),
      // an index that has not caught up with what its harness just made
      listSessions: async (a, r) => (await base.listSessions(a, r)).filter((s) => !s.id.startsWith("new-")),
      getSession: (a, r, s) => base.getSession(a, r, s),
      sendMessage: (a, r, s, t, m) => base.sendMessage(a, r, s, t, m),
      createSession: (a, r) => base.createSession(a, r),
    };
    renderShaped(behind);
    await openTree();
    await userEvent.click(screen.getByTestId("new-session-fennel"));
    await screen.findByTestId("session-new-1");
    // a turn in it makes the pane refresh the list — which still does not know the session
    await userEvent.type(screen.getByLabelText("message"), "first words");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await screen.findByText(REPLY, {}, { timeout: 10_000 });
    expect(screen.getByTestId("session-new-1")).toBeInTheDocument();
  });

  it("says so when the harness refuses, and the tree gains nothing", async () => {
    const refusing: Connector = {
      listAgents: () => Promise.resolve(agents),
      listSessions: (a, r) => Promise.resolve(fixtureSessions[`${a}/${r}`] ?? []),
      getSession: (a, r, s) => Promise.resolve((fixtureSessions[`${a}/${r}`] ?? []).find((x) => x.id === s) as Session),
      createSession: vi.fn(async () => {
        throw new Error("this harness cannot create sessions (no plugin)");
      }),
    };
    renderShaped(refusing);
    await openTree();
    await userEvent.click(screen.getByTestId("new-session-fennel"));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "could not start a session on fennel: this harness cannot create sessions (no plugin)",
    );
    expect(screen.queryByTestId("session-new-1")).toBeNull();
    // and the row can be tried again
    expect(screen.getByTestId("new-session-fennel")).toBeEnabled();
  });
});

describe("The human in the window", () => {
  it("leaves the rail without a header and puts search, settings and theme in the footer", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    const rail = screen.getByRole("navigation", { name: "agents" });
    // no rail header and no mark; the heading stays for the landmark and assistive tech
    expect(rail.querySelector(".pane-head")).toBeNull();
    expect(rail.querySelector(".logo")).toBeNull();
    expect(within(rail).getByRole("heading", { name: "agents" })).toHaveClass("sr-only");
    expect(within(rail).getByTestId("command-open").closest(".rail-foot")).toBeTruthy();
    expect(within(rail).getByTestId("rail-user")).toHaveTextContent("Avery Quinn");
    expect(within(rail).getByTestId("avatar-avery")).toBeInTheDocument();
    expect(within(rail).getByTestId("open-settings").closest(".rail-foot")).toBeTruthy();
    expect(within(rail).getByTestId("scheme-toggle").closest(".rail-foot")).toBeTruthy();
  });

  it("opens the merged account and settings page from the user block", async () => {
    // 2026-12-10: settings and profile became one page; the bottom user block stays the account door
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("rail-user"));
    const page = await screen.findByTestId("settings");
    expect(within(page).getByText("Avery Quinn")).toBeInTheDocument();
    expect(within(page).getByRole("heading", { name: "appearance" })).toBeInTheDocument();
    expect(within(page).getByRole("heading", { name: "agents in the left panel" })).toBeInTheDocument();
  });

  it("puts the human's avatar on their own transcript lines, beside the agent's", async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeInTheDocument());
    const human = document.querySelector(".item-user");
    const agentLine = document.querySelector(".item-assistant");
    expect(human?.querySelector(".avatar")).toHaveAttribute("data-testid", "avatar-avery");
    expect(agentLine?.querySelector(".avatar")).toHaveAttribute("data-testid", "avatar-fennel");
  });

  it("shows the account and the control plane only when the user is an admin and the link is configured", async () => {
    const me = {
      user: { ...DEFAULT_USER, role: "admin" as const },
      preferences: {},
      controlPlaneUrl: "https://control.example/",
    };
    render(<App connector={new FakeConnector()} me={me} now={NOW} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("open-settings"));
    const settings = screen.getByTestId("settings");
    expect(settings).toHaveTextContent("Avery Quinn");
    expect(within(settings).getByRole("link", { name: /control plane/ })).toHaveAttribute("href", "https://control.example/");
  });

  it("hides the control plane link from a member", async () => {
    const me = {
      user: { ...DEFAULT_USER, role: "member" as const },
      preferences: {},
      controlPlaneUrl: "https://control.example/",
    };
    render(<App connector={new FakeConnector()} me={me} now={NOW} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("open-settings"));
    expect(within(screen.getByTestId("settings")).queryByRole("link", { name: /control plane/ })).toBeNull();
  });

  it("hides an agent from the rail from settings, while the palette still knows it", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("open-settings"));
    const toggle = screen.getByTestId("agent-visible-willow");
    await userEvent.click(toggle);
    expect(toggle).not.toBeChecked();
    await userEvent.click(screen.getByTestId("settings-close"));
    expect(screen.queryByTestId("agent-willow")).toBeNull();
    expect(JSON.parse(window.localStorage.getItem("aviary.user.avery.hiddenAgents") ?? "[]")).toContain("willow");
    await userEvent.click(screen.getByTestId("command-open"));
    expect(screen.getByRole("dialog", { name: "command palette" })).toHaveTextContent("Willow");
  });

  it("does not land on a hidden agent on a fresh window", async () => {
    window.localStorage.setItem("aviary.user.avery.hiddenAgents", JSON.stringify(["fennel"]));
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-agent")).toHaveTextContent("Willow"));
    expect(screen.queryByTestId("agent-fennel")).toBeNull();
  });

  it("keeps the chat header one band, with the content toggle at the far right and no colour picker", async () => {
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toBeInTheDocument());
    const header = screen.getByTestId("session-header");
    expect(within(header).getByTestId("session-state").closest(".detail-meta")).toBeTruthy();
    expect(within(header).queryByTestId("theme-toggle")).toBeNull();
    const tools = header.lastElementChild as HTMLElement;
    expect(tools).toHaveClass("detail-tools");
    expect(within(tools).getByTestId("content-toggle")).toBeInTheDocument();
  });

  it("filters a finished aerie task out of the rail and keeps it behind the agent page's closed toggle", async () => {
    const done: Session = {
      ...fixtureSessions["fennel/dsh-agent-host:9207"][0],
      id: "aerie-done",
      title: "a finished task",
      status: "done",
      origin: "task",
    };
    const sessions = { ...fixtureSessions, "fennel/dsh-agent-host:9207": [...fixtureSessions["fennel/dsh-agent-host:9207"], done] };
    renderApp(new FakeConnector(agents, sessions));
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeInTheDocument());
    expect(screen.queryByTestId("session-aerie-done")).toBeNull();
    await userEvent.click(screen.getByTestId("agent-more-fennel"));
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    expect(screen.getByTestId("agent-session-aerie-done")).toHaveTextContent("closed");
  });
});

describe("The location is the window's history", () => {
  const url = () => window.location.search;

  it("opens the conversation the URL names, over the remembered one", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    expect(url()).toContain("agent=coral");
    expect(url()).toContain("session=sess-main");
  });

  it("pushes a session selection and Back returns to the one before it", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
    const before = url();
    await userEvent.click(await screen.findByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-sess-main"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    await waitFor(() => expect(url()).toContain("session=sess-main"));
    expect(url()).not.toBe(before);

    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
  });

  it("puts the content tab in the URL, and Back restores the previous tab", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    await userEvent.click(screen.getByTestId("content-toggle"));
    // artifacts are home cards until opened; open Alert, then Grafana, each as a navigation
    await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));
    const alert = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(alert).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(url()).toContain("panel=1"));
    await waitFor(() => expect(url()).toContain("tab=artifact%3Aa-1"));

    await userEvent.click(screen.getByTestId("content-tab-home"));
    await userEvent.click(await screen.findByRole("button", { name: "open Grafana — metrics" }));
    await waitFor(() => expect(url()).toContain("tab=artifact%3Aa-2"));
    expect(screen.getByRole("tab", { name: /Grafana/ })).toHaveAttribute("aria-selected", "true");

    // opening Grafana from the home card recorded the home tab as the step between the documents
    act(() => window.history.back());
    await waitFor(() =>
      expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true"),
    );
    act(() => window.history.back());
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true"),
    );
  });

  it("restores a deep-linked tab once the session has been read", async () => {
    window.history.replaceState(
      null,
      "",
      "/?agent=coral&runtime=aerie-main&session=sess-main&panel=1&tab=artifact%3Aa-1",
    );
    renderApp();
    const tab = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    expect(within(screen.getByRole("tabpanel")).getByTitle(/Alert mix/)).toBeInTheDocument();
  });

  it("remembers Home for one chat without closing its open document", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const first = renderApp();
    await userEvent.click(await screen.findByTestId("content-toggle"));
    await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));
    await userEvent.click(screen.getByTestId("content-tab-home"));

    await userEvent.click(screen.getByTestId("session-task-ci"));
    await userEvent.click(screen.getByTestId("session-sess-main"));
    expect(await screen.findByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true");

    first.unmount();
    window.history.replaceState(null, "", "/");
    renderApp();
    expect(await screen.findByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true");
  });

  it("restores a saved artifact tab that the cached transcript does not know yet", async () => {
    const agent = "coral";
    const runtime = "aerie-main";
    const sessionId = "sess-main";
    const scope = readKey(agent, runtime, sessionId);
    const connector = new FakeConnector();
    const latest = await connector.getSession(agent, runtime, sessionId);
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: [agent] }, "avery");
    writeTranscriptCache({ [scope]: { ...latest, artifacts: [] } }, "avery");
    writeContentStore({
      open: true,
      sessions: {
        [scope]: {
          tabs: [{ id: "artifact:a-1", title: "Alert mix", kind: "html" }],
          activeId: "artifact:a-1",
          closed: [],
        },
      },
    }, "avery");
    window.history.replaceState(null, "", `/?agent=${agent}&runtime=${runtime}&session=${sessionId}`);
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.spyOn(connector, "getSession").mockImplementation(async () => {
      await gate;
      return latest;
    });

    renderApp(connector);
    await screen.findByTestId("content-panel");
    expect(screen.queryByRole("tab", { name: /Alert mix/ })).not.toBeInTheDocument();
    await act(async () => { release(); });
    expect(await screen.findByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps open tabs separate when two agents list the same session ID", async () => {
    const agent = "coral";
    const runtime = "aerie-main";
    const sessionId = "sess-main";
    const fennelRuntime = "dsh-agent-host:9207";
    const session = await new FakeConnector().getSession(agent, runtime, sessionId);
    const other: Session = { ...session, title: "Fennel's thread", artifacts: [], items: [] };
    const connector = new FakeConnector(agents, { ...fixtureSessions, [`fennel/${fennelRuntime}`]: [other] });
    window.history.replaceState(null, "", `/?agent=${agent}&runtime=${runtime}&session=${sessionId}`);
    renderApp(connector);
    await userEvent.click(await screen.findByTestId("content-toggle"));
    await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));

    await userEvent.click(screen.getByRole("button", { name: /^Fennel/ }));
    await userEvent.click(within(group("Fennel")).getByTestId(`session-${sessionId}`));
    expect(screen.getByTestId("session-header")).toHaveTextContent("Fennel's thread");
    expect(screen.queryByRole("tab", { name: /Alert mix/ })).not.toBeInTheDocument();

    await userEvent.click(within(group("Coral")).getByTestId(`session-${sessionId}`));
    expect(await screen.findByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true");
  });

  it("shows a newly published artifact even after prefetching an older bundle", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const first: Artifact = { id: "first", title: "First report", kind: "html", url: "/first" };
    const second: Artifact = { id: "second", title: "Second report", kind: "html", url: "/second" };
    let published = [first];
    class ArtifactConnector extends FakeConnector {
      async getSession(...args: Parameters<FakeConnector["getSession"]>) {
        const session = await super.getSession(...args);
        return session.id === "sess-main" ? { ...session, artifacts: published } : session;
      }

      async getArtifacts() {
        return [{ ...first, html: "<h1>Prefetched report</h1>" }];
      }
    }

    render(<App connector={new ArtifactConnector()} now={NOW} timing={{ prefetchDelayMs: 0 }} />);
    await userEvent.click(await screen.findByTestId("content-toggle"));
    await userEvent.click(await screen.findByRole("button", { name: "open First report" }));
    await waitFor(() => expect(within(screen.getByRole("tabpanel")).getByTitle("First report"))
      .toHaveAttribute("srcdoc", expect.stringContaining("Prefetched report")));
    await userEvent.click(screen.getByTestId("content-toggle"));

    published = [second];
    await userEvent.click(screen.getByTestId("content-toggle"));
    await userEvent.click(screen.getByTestId("content-tab-home"));
    expect(await screen.findByRole("button", { name: "open Second report" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "open First report" })).not.toBeInTheDocument();
  });

  it("catches up on reconnect without replacing a slow in-flight transcript read", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const connector = new FakeConnector();
    const getSession = connector.getSession.bind(connector);
    const read = vi.spyOn(connector, "getSession");
    renderApp(connector);
    await waitFor(() => {
      expect(screen.getByTestId("session-header")).toHaveTextContent("the thread");
      expect(screen.queryByTestId("transcript-loading")).not.toBeInTheDocument();
    });
    read.mockClear();

    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    read.mockImplementationOnce(async (...args) => {
      await gate;
      const session = await getSession(...args);
      return {
        ...session,
        items: [...session.items, { id: "after-reconnect", role: "assistant", at: session.asOf, text: "Recovered reply" }],
      };
    });

    await act(async () => { window.dispatchEvent(new Event("online")); });
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => { release(); });
    expect(await screen.findByText("Recovered reply")).toBeInTheDocument();
    await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  });

  it("reads the full list and transcript when the event stream reconnects without a browser online event", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const stream = new EventTarget();
    const eventSource = vi.fn(class {
      addEventListener = stream.addEventListener.bind(stream);
      removeEventListener = stream.removeEventListener.bind(stream);
      close() {}
    });
    vi.stubGlobal("EventSource", eventSource);
    try {
      const connector = new FakeConnector();
      const list = vi.spyOn(connector, "listSessions");
      const getSession = connector.getSession.bind(connector);
      const read = vi.spyOn(connector, "getSession");
      const view = renderApp(connector);
      try {
        await screen.findByTestId("session-detail");
        await waitFor(() => expect(eventSource).toHaveBeenCalled());
        await act(async () => { stream.dispatchEvent(new Event("open")); });
        list.mockClear();
        read.mockImplementation(async (...args) => {
          const session = await getSession(...args);
          return {
            ...session,
            items: [...session.items, { id: "after-stream-gap", role: "assistant", at: session.asOf, text: "Reply missed by stream" }],
          };
        });

        await act(async () => {
          stream.dispatchEvent(new Event("error"));
          stream.dispatchEvent(new Event("open"));
        });
        expect(await screen.findByText("Reply missed by stream")).toBeInTheDocument();
        expect(list).toHaveBeenCalledWith("coral", "aerie-main");
      } finally {
        view.unmount();
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps a newer transcript when an older read finishes after reconnect", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const connector = new FakeConnector();
    const getSession = connector.getSession.bind(connector);
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const observation = async (text: string, args: Parameters<FakeConnector["getSession"]>) => {
      const session = await getSession(...args);
      return {
        ...session,
        items: [...session.items, { id: "latest-reply", role: "assistant" as const, at: session.asOf, text }],
      };
    };
    const read = vi.spyOn(connector, "getSession")
      .mockImplementationOnce(async (...args) => {
        await gate;
        return observation("Older reply", args);
      })
      .mockImplementationOnce((...args) => observation("Newer reply", args));

    renderApp(connector);
    await waitFor(() => expect(read).toHaveBeenCalledTimes(1));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(await screen.findByText("Newer reply")).toBeInTheDocument();
    await act(async () => { release(); });
    expect(screen.getByText("Newer reply")).toBeInTheDocument();
    expect(screen.queryByText("Older reply")).not.toBeInTheDocument();
  });

  it("does not reopen a session when a list started before its close event returns", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const stream = new EventTarget();
    vi.stubGlobal("EventSource", class {
      addEventListener = stream.addEventListener.bind(stream);
      removeEventListener = stream.removeEventListener.bind(stream);
      close() {}
    });

    const connector = new FakeConnector();
    const view = renderApp(connector);
    try {
      await screen.findByTestId("session-sess-main");
      const listSessions = connector.listSessions.bind(connector);
      let release = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const requested = vi.fn();
      let closed = false;
      vi.spyOn(connector, "listSessions").mockImplementation(async (agent, runtime) => {
        const wasClosed = closed;
        if (agent === "coral") {
          requested();
          await gate;
        }
        const rows = await listSessions(agent, runtime);
        return rows.map((row) => row.id === "sess-main" ? { ...row, closed: wasClosed } : row);
      });
      await act(async () => { window.dispatchEvent(new Event("online")); });
      await waitFor(() => expect(requested).toHaveBeenCalled());
      await act(async () => {
        closed = true;
        stream.dispatchEvent(new MessageEvent("aviary/closed", {
          data: JSON.stringify({ sessionId: "sess-main", closed }),
        }));
      });
      expect(screen.queryByTestId("session-sess-main")).not.toBeInTheDocument();
      await act(async () => { release(); });
      expect(screen.queryByTestId("session-sess-main")).not.toBeInTheDocument();
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("does not undo streamed progress when an in-flight transcript returns", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const stream = new EventTarget();
    vi.stubGlobal("EventSource", class {
      addEventListener = stream.addEventListener.bind(stream);
      removeEventListener = stream.removeEventListener.bind(stream);
      close() {}
    });
    const connector = new FakeConnector();
    const getSession = connector.getSession.bind(connector);
    const view = renderApp(connector);
    try {
      await screen.findByTestId("session-detail");
      await waitFor(() => expect(screen.queryByTestId("transcript-loading")).not.toBeInTheDocument());
      let release = () => {};
      const gate = new Promise<void>((resolve) => { release = resolve; });
      const task = { id: "stream-work", label: "Streamed work", state: "active" as const, at: NOW.toISOString(), updatedAt: NOW.toISOString() };
      const read = vi.spyOn(connector, "getSession")
        .mockImplementation(async (...args) => ({ ...await getSession(...args), progress: [task] }))
        .mockImplementationOnce(async (...args) => {
          await gate;
          return { ...await getSession(...args), asOf: new Date(NOW.getTime() + 1_000).toISOString(), progress: [] };
        });
      await act(async () => { window.dispatchEvent(new Event("online")); });
      await waitFor(() => expect(read).toHaveBeenCalledOnce());
      await act(async () => {
        stream.dispatchEvent(new MessageEvent("aviary/progress", {
          data: JSON.stringify({ sessionId: "sess-main", task }),
        }));
      });
      expect(screen.getByTestId("session-sess-main")).toHaveTextContent("working");
      await act(async () => { release(); });
      expect(screen.getByTestId("session-sess-main")).toHaveTextContent("working");
      expect(screen.getByTestId("session-header")).toHaveTextContent("working");
    } finally {
      view.unmount();
      vi.unstubAllGlobals();
    }
  });

  it("does not roll back the rail when a slow fleet refresh finishes after the selected runtime", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    const connector = new FakeConnector();
    renderApp(connector);
    await screen.findByTestId("session-sess-main");
    const listSessions = connector.listSessions.bind(connector);
    let release = () => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const called = vi.fn();
    vi.spyOn(connector, "listSessions").mockImplementation(async (agent, runtime, since) => {
      const rows = await listSessions(agent, runtime, since);
      if (agent !== "coral") return rows;
      if (since) {
        called();
        await gate;
      }
      return rows.map((row) => row.id === "sess-main"
        ? { ...row, title: since ? "Older rail title" : "Current rail title" }
        : row);
    });

    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(called).toHaveBeenCalledOnce();
    const row = screen.getByTestId("session-sess-main");
    await waitFor(() => expect(row).toHaveTextContent("Current rail title"));
    await act(async () => { release(); });
    expect(row).toHaveTextContent("Current rail title");
  });

  it("remembers the open panel and its selected document across a relaunch", async () => {
    const first = renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await screen.findByTestId("session-detail");
    await userEvent.click(screen.getByTestId("content-toggle"));
    await screen.findByTestId("content-panel");
    await userEvent.click(screen.getByTestId("content-url-open"));
    await userEvent.type(screen.getByLabelText("content URL"), "grafana.example.com");
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    const tab = await screen.findByRole("tab", { name: /grafana\.example\.com/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    // the descriptor reaches storage, not the document
    await waitFor(() =>
      expect(window.localStorage.getItem("aviary.user.avery.content")).toContain("url:https://grafana.example.com/"),
    );
    first.unmount();

    // the shell launches at `/` every time; the saved panel is what brings the tab back
    window.history.replaceState(null, "", "/");
    renderApp();
    const restored = await screen.findByRole("tab", { name: /grafana\.example\.com/ });
    expect(restored).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("content-panel")).toBeInTheDocument();
  });

  it("restores an artifact tab from the session, not from a stored payload", async () => {
    window.history.replaceState(
      null,
      "",
      "/?agent=coral&runtime=aerie-main&session=sess-main&panel=1&tab=artifact%3Aa-1",
    );
    const first = renderApp();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    const alert = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(alert).toHaveAttribute("aria-selected", "true"));
    await userEvent.click(screen.getByTestId("content-tab-home"));
    await userEvent.click(await screen.findByRole("button", { name: "open Grafana — metrics" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: /Grafana/ })).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(window.localStorage.getItem("aviary.user.avery.content")).toContain("artifact:a-2"));
    first.unmount();

    window.history.replaceState(null, "", "/");
    renderApp();
    const restored = await screen.findByRole("tab", { name: /Grafana/ });
    await waitFor(() => expect(restored).toHaveAttribute("aria-selected", "true"));
  });

  it("opens a deep-linked artifact unless it is in the closed list, even with other saved tabs", async () => {
    const sessionScope = readKey("coral", "aerie-main", "sess-main");
    writeContentStore(
      {
        open: true,
        sessions: {
          [sessionScope]: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
            closed: [],
          },
        },
      },
      "avery",
    );
    window.history.replaceState(
      null,
      "",
      "/?agent=coral&runtime=aerie-main&session=sess-main&panel=1&tab=artifact%3Aa-1",
    );
    renderApp();
    const alert = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(alert).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByRole("tab", { name: /grafana\.example\.com/ })).toBeInTheDocument();
  });

  it("keeps a closed tab closed when the session is loaded again", async () => {
    window.history.replaceState(
      null,
      "",
      "/?agent=coral&runtime=aerie-main&session=sess-main&panel=1&tab=artifact%3Aa-1",
    );
    const first = renderApp();
    const alert = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(alert).toHaveAttribute("aria-selected", "true"));
    await userEvent.click(screen.getByTestId("content-tab-close-artifact:a-1"));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /Alert mix/ })).toBeNull());
    // the close is the durable fact: the tab is gone from the saved list
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("aviary.user.avery.content") ?? "{}");
      const sessionScope = readKey("coral", "aerie-main", "sess-main");
      expect(saved.sessions[sessionScope].tabs).toEqual([]);
      expect(saved.sessions[sessionScope].closed).toContain("artifact:a-1");
    });
    first.unmount();

    window.history.replaceState(null, "", "/");
    renderApp();
    await screen.findByTestId("content-panel");
    await screen.findByTestId("content-home");
    expect(screen.queryByRole("tab", { name: /Alert mix/ })).toBeNull();
  });

  it("does not reopen a closed tab when the session is visited again", async () => {
    window.history.replaceState(
      null,
      "",
      "/?agent=coral&runtime=aerie-main&session=sess-main&panel=1&tab=artifact%3Aa-1",
    );
    renderApp();
    const alert = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(alert).toHaveAttribute("aria-selected", "true"));
    await userEvent.click(screen.getByTestId("content-tab-close-artifact:a-1"));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /Alert mix/ })).toBeNull());

    await userEvent.click(screen.getByTestId("session-task-ci"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("storage capacity sweep"));
    await userEvent.click(screen.getByTestId("session-sess-main"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    expect(screen.queryByRole("tab", { name: /Alert mix/ })).toBeNull();
  });

  it("persists a URL tab closed before the transcript has loaded", async () => {
    window.history.replaceState(null, "", "/?agent=coral&runtime=aerie-main&session=sess-main");
    window.localStorage.setItem(
      "aviary.user.avery.selection",
      JSON.stringify({ agentId: "coral", runtimeId: "aerie-main", sessionId: "sess-main" }),
    );
    window.localStorage.setItem(
      "aviary.user.avery.content",
      JSON.stringify({
        version: 2,
        open: true,
        sessions: {
          "sess-main": {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
            closed: [],
          },
        },
      }),
    );

    const base = new FakeConnector();
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === "getSession") {
          return async (...args: unknown[]) => {
            await gate;
            return (target.getSession as (...a: unknown[]) => Promise<Session>)(...args);
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Connector;

    const first = renderApp(slow);
    const tab = await screen.findByRole("tab", { name: /grafana\.example\.com/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    await userEvent.click(screen.getByRole("button", { name: "close grafana.example.com" }));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /grafana\.example\.com/ })).toBeNull());
    // the close is written while the transcript is still loading, not deferred until the restore
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("aviary.user.avery.content") ?? "{}");
      const sessionScope = readKey("coral", "aerie-main", "sess-main");
      expect(saved.sessions[sessionScope].tabs).toEqual([]);
      expect(saved.sessions[sessionScope].closed).toContain("url:https://grafana.example.com/");
    });

    release();
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    expect(screen.queryByRole("tab", { name: /grafana\.example\.com/ })).toBeNull();
    first.unmount();

    // a stale URL that still names the closed tab must not reopen it
    window.history.replaceState(
      null,
      "",
      "/?agent=coral&runtime=aerie-main&session=sess-main&panel=1&tab=url%3Ahttps%3A%2F%2Fgrafana.example.com%2F",
    );
    renderApp();
    await screen.findByTestId("content-panel");
    expect(screen.queryByRole("tab", { name: /grafana\.example\.com/ })).toBeNull();
  });

  it("opens settings as a route and Back returns to the conversation", async () => {
    renderApp();
    await screen.findByTestId("session-detail");
    await userEvent.click(screen.getByTestId("open-settings"));
    await screen.findByTestId("settings");
    await waitFor(() => expect(url()).toBe("?view=settings"));

    act(() => window.history.back());
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeInTheDocument());
    expect(screen.queryByTestId("settings")).toBeNull();
    expect(url()).toContain("session=");
  });
});

describe("Content panel — one clear model", () => {
  const RUNTIME = "aerie-main";
  const SESSION = "sess-main";
  const SCOPE = readKey("coral", RUNTIME, SESSION);
  const openCoral = async () => {
    await screen.findByRole("navigation", { name: "agents" });
    if (!screen.queryByTestId(`session-${SESSION}`)) {
      await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    }
    await userEvent.click(await screen.findByTestId(`session-${SESSION}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
  };

  it("on a phone, opening a chat never forces the content sheet", async () => {
    setViewport("narrow");
    writeFleetCache({ agents, sessions: fixtureSessions, expanded: ["coral"] }, "avery");
    window.localStorage.setItem(
      "aviary.user.avery.selection",
      JSON.stringify({ agentId: "coral", runtimeId: RUNTIME, sessionId: SESSION }),
    );
    writeContentStore(
      {
        open: true,
        sessions: {
          [SCOPE]: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
            closed: [],
          },
        },
      },
      "avery",
    );
    renderApp();
    await userEvent.click(await screen.findByTestId(`session-${SESSION}`));
    await screen.findByTestId("session-detail");
    expect(screen.queryByTestId("content-panel")).toBeNull();
    // the sheet opens only when the reader asks for it
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(await screen.findByTestId("content-panel")).toBeInTheDocument();
  });

  it("on a phone, an auto artifact joins the strip without opening the sheet", async () => {
    setViewport("narrow");
    const key = "coral/aerie-main";
    const base = fixtureSessions[key].find((item) => item.id === SESSION)!;
    const auto = { ...base, artifacts: [{ ...pushedArtifacts.html, open: "auto" as const, sessionId: SESSION }] };
    const sessions = { ...fixtureSessions, [key]: fixtureSessions[key].map((item) => (item.id === SESSION ? auto : item)) };
    writeFleetCache({ agents, sessions, expanded: ["coral"] }, "avery");
    window.localStorage.setItem(
      "aviary.user.avery.selection",
      JSON.stringify({ agentId: "coral", runtimeId: RUNTIME, sessionId: SESSION }),
    );
    render(<App connector={new FakeConnector(undefined, sessions, 0, undefined, { projections: true })} now={NOW} />);
    await userEvent.click(await screen.findByTestId(`session-${SESSION}`));
    await screen.findByTestId("session-detail");
    await waitFor(() => expect(screen.getByTestId("content-toggle")).toHaveAttribute("aria-label", "open content (1 tab)"));
    expect(screen.queryByTestId("content-panel")).toBeNull();
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true");
  });

  it("remembers the selected tab and home across reloads, and keeps the open tabs", async () => {
    const first = renderApp();
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true"),
    );
    await userEvent.click(screen.getByTestId("content-tab-home"));
    await waitFor(() => expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true"));
    first.unmount();

    const second = renderApp();
    await openCoral();
    await waitFor(() => expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true"));
    expect(screen.getByRole("tab", { name: /Alert mix/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: /Alert mix/ }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true"),
    );
    second.unmount();

    renderApp();
    await openCoral();
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true"),
    );
  });

  it("a closed tab stays closed until its file is opened again explicitly", async () => {
    renderApp();
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));
    await waitFor(() =>
      expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "true"),
    );
    await userEvent.click(screen.getByTestId("content-tab-close-artifact:a-1"));
    await waitFor(() => expect(screen.queryByRole("tab", { name: /Alert mix/ })).toBeNull());
    const readTabs = () => {
      const saved = JSON.parse(window.localStorage.getItem("aviary.user.avery.content") ?? "{}");
      return (saved.sessions?.[SCOPE]?.tabs ?? []) as { id: string }[];
    };
    await waitFor(() => expect(readTabs()).toEqual([]));

    // an explicit open from the home files card is the only thing that brings it back
    await userEvent.click(screen.getByTestId("content-tab-home"));
    await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));
    const tab = await screen.findByRole("tab", { name: /Alert mix/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() => expect(readTabs().map((item) => item.id)).toContain("artifact:a-1"));
  });
});

describe("Privacy — private/public mode and sensitive sessions", () => {
  const RUNTIME = "aerie-main";
  const SESSION = "sess-main";
  const KEY = `coral/${RUNTIME}`;
  const SCOPE = readKey("coral", RUNTIME, SESSION);
  const tagged = (ids: string[], tag = "nsfw") => ({
    ...fixtureSessions,
    [KEY]: (fixtureSessions[KEY] ?? []).map((session) =>
      ids.includes(session.id) ? { ...session, tags: [tag] } : session,
    ),
  });
  const connect = (sessions: Record<string, Session[]> = fixtureSessions) =>
    new FakeConnector(undefined, sessions, 0, undefined, { projections: true });
  const openCoralThread = async () => {
    await screen.findByRole("navigation", { name: "agents" });
    if (!screen.queryByTestId(`session-${SESSION}`)) {
      await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    }
    await userEvent.click(await screen.findByTestId(`session-${SESSION}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
  };
  /** The double-click on the rail user avatar is the quick mode toggle; the aura marks private mode. */
  const toggleMode = () => userEvent.dblClick(screen.getByTestId("rail-user-avatar"));
  const auraShown = () => screen.getByTestId("rail-user-avatar").querySelector(".avatar-aura") !== null;

  it("double-clicking the rail user avatar toggles private/public without opening settings", async () => {
    renderApp(connect());
    await screen.findByRole("navigation", { name: "agents" });
    const avatar = screen.getByTestId("rail-user-avatar");
    expect(auraShown()).toBe(true);
    await userEvent.dblClick(avatar);
    await waitFor(() => expect(auraShown()).toBe(false));
    expect(screen.queryByTestId("settings")).toBeNull();
    expect(screen.queryByTestId("privacy-toggle")).toBeNull();
    await userEvent.dblClick(avatar);
    await waitFor(() => expect(auraShown()).toBe(true));
    expect(screen.queryByTestId("settings")).toBeNull();
    await userEvent.click(screen.getByTestId("open-settings"));
    expect(await screen.findByTestId("settings")).toBeInTheDocument();
  });

  it("marks private chats on their session icon and gives the agent and user an avatar aura in private mode", async () => {
    renderApp(connect(tagged([SESSION])));
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    const row = await screen.findByTestId(`session-${SESSION}`);
    expect(within(row).getByTestId(`session-private-${SESSION}`)).toBeInTheDocument();
    // only the agent with a sensitive chat carries the ring; the user avatar marks private mode
    expect(screen.getByTestId("agent-coral").querySelector(".avatar-aura")).not.toBeNull();
    expect(screen.getByTestId("agent-fennel").querySelector(".avatar-aura")).toBeNull();
    expect(screen.getByTestId("rail-user-avatar").querySelector(".avatar-aura")).not.toBeNull();

    await userEvent.click(screen.getByTestId("agent-more-coral"));
    await screen.findByTestId("agent-page");
    expect(await screen.findByTestId(`agent-session-private-${SESSION}`)).toBeInTheDocument();
    expect(screen.getByTestId("agent-page").querySelector(".agent-head .avatar-aura")).not.toBeNull();

    await toggleMode();
    await waitFor(() => expect(auraShown()).toBe(false));
    expect(screen.getByTestId("agent-coral").querySelector(".avatar-aura")).toBeNull();
  });

  it("closed sensitive chats keep their lock but do not give the agent an aura", async () => {
    const closedTagged = {
      ...fixtureSessions,
      [KEY]: (fixtureSessions[KEY] ?? []).map((session) =>
        session.id === SESSION ? { ...session, closed: true, tags: ["intimate"] } : session,
      ),
    };
    renderApp(connect(closedTagged));
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    // the closed chat leaves the rail and no longer marks the agent's avatar
    expect(screen.queryByTestId(`session-${SESSION}`)).toBeNull();
    expect(screen.getByTestId("agent-coral").querySelector(".avatar-aura")).toBeNull();

    await userEvent.click(screen.getByTestId("agent-more-coral"));
    await screen.findByTestId("agent-page");
    expect(screen.getByTestId("agent-page").querySelector(".agent-head .avatar-aura")).toBeNull();
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    expect(await screen.findByTestId(`agent-session-private-${SESSION}`)).toBeInTheDocument();
  });

  it("public mode hides tagged sessions from the rail, agent page, palette and counts", async () => {
    writePrivacyMode("public", "avery");
    renderApp(connect(tagged([SESSION, "task-overdue"])));
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    await screen.findByTestId("session-task-ci");
    expect(screen.queryByTestId(`session-${SESSION}`)).toBeNull();
    expect(screen.queryByTestId("session-task-overdue")).toBeNull();
    expect(screen.queryByTestId("attention-coral")).toBeNull();
    // the rail does not advertise the mode (it has no header at all); the aura's absence is the cue
    expect(screen.queryByTestId("privacy-toggle")).toBeNull();
    const rail = screen.getByRole("navigation", { name: "agents" });
    expect(rail.querySelector(".pane-head")).toBeNull();
    expect(within(rail).queryByText("aviary")).toBeNull();
    expect(auraShown()).toBe(false);

    await userEvent.click(screen.getByTestId("agent-more-coral"));
    await screen.findByTestId("agent-page");
    expect(await screen.findByTestId("agent-session-task-ci")).toBeInTheDocument();
    expect(screen.queryByTestId(`agent-session-${SESSION}`)).toBeNull();
    expect(screen.queryByTestId("agent-session-task-overdue")).toBeNull();

    await userEvent.click(screen.getByTestId("command-open"));
    await userEvent.type(screen.getByLabelText("search and commands"), "the thread");
    expect(screen.queryByRole("option", { name: /the thread/i })).toBeNull();
    await userEvent.clear(screen.getByLabelText("search and commands"));
    await userEvent.type(screen.getByLabelText("search and commands"), "document reindex");
    expect(screen.queryByRole("option", { name: /document reindex/i })).toBeNull();
  });

  it("a hidden deep link never opens its session and falls back to a visible chat", async () => {
    writePrivacyMode("public", "avery");
    window.history.replaceState(null, "", `/?agent=coral&runtime=${RUNTIME}&session=${SESSION}`);
    renderApp(connect(tagged([SESSION])));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("storage capacity sweep"));
    expect(screen.queryByText("the thread")).toBeNull();
    await waitFor(() => expect(window.location.search).toContain("session=task-ci"));
    expect(window.location.search).not.toContain(`session=${SESSION}`);
  });

  it("a manual override marks a session sensitive and public mode hides it until switched back", async () => {
    renderApp(connect());
    await openCoralThread();
    await userEvent.click(screen.getByTestId("session-sensitive-toggle"));
    await waitFor(() => expect(screen.getByTestId("session-sensitive-tag")).toHaveTextContent("nsfw"));
    expect(readSessionSensitivity("avery")[SCOPE]).toBe(true);

    await toggleMode();
    await waitFor(() => expect(readPrivacyMode("avery")).toBe("public"));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("storage capacity sweep"));
    expect(screen.queryByTestId(`session-${SESSION}`)).toBeNull();
    await waitFor(() => expect(window.location.search).not.toContain(`session=${SESSION}`));
    expect(readPrivacyMode("avery")).toBe("public");

    await toggleMode();
    await waitFor(() => expect(readPrivacyMode("avery")).toBe("private"));
    await userEvent.click(await screen.findByTestId(`session-${SESSION}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));
    expect(screen.getByTestId("session-sensitive-tag")).toHaveTextContent("nsfw");
  });

  it("a per-user override can treat an agent-tagged session as normal in public mode", async () => {
    renderApp(connect(tagged([SESSION], "intimate")));
    await openCoralThread();
    expect(screen.getByTestId("session-sensitive-tag")).toHaveTextContent("intimate");
    await userEvent.click(screen.getByTestId("session-sensitive-toggle"));
    await waitFor(() => expect(screen.queryByTestId("session-sensitive-tag")).toBeNull());
    expect(readSessionSensitivity("avery")[SCOPE]).toBe(false);

    await toggleMode();
    await waitFor(() => expect(readPrivacyMode("avery")).toBe("public"));
    expect(screen.getByTestId("session-header")).toHaveTextContent("the thread");
    expect(screen.getByTestId(`session-${SESSION}`)).toBeInTheDocument();
  });
});

describe("Pinned sessions — the rail's shelf", () => {
  const RUNTIME = "aerie-main";
  const SESSION = "sess-main";
  const KEY = `coral/${RUNTIME}`;
  const SCOPE = readKey("coral", RUNTIME, SESSION);
  const connect = (sessions: Record<string, Session[]> = fixtureSessions) =>
    new FakeConnector(undefined, sessions, 0, undefined, { projections: true });
  const openCoralGroup = async () => {
    await screen.findByRole("navigation", { name: "agents" });
    if (!screen.queryByTestId(`session-${SESSION}`)) {
      await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    }
    await screen.findByTestId(`session-${SESSION}`);
  };

  it("pins a rail session into a compact shelf above the agents, opens it and unpins it", async () => {
    renderApp(connect());
    await openCoralGroup();
    expect(screen.queryByTestId("rail-pinned")).toBeNull();
    const pin = screen.getByTestId(`session-pin-${SESSION}`);
    expect(pin).toHaveAccessibleName("pin the thread");
    expect(pin).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(pin);

    const shelf = await screen.findByTestId("rail-pinned");
    const rail = screen.getByRole("navigation", { name: "agents" });
    expect(within(rail).getByTestId("rail-pinned")).toBe(shelf);
    expect(shelf.compareDocumentPosition(rail.querySelector(".rail-list")!)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    const pinned = within(shelf).getByTestId(`pinned-session-${SESSION}`);
    expect(pinned).toHaveTextContent("the thread");
    expect(pinned).toHaveTextContent("Coral");
    expect(within(pinned).getByTestId("pinned-avatar-coral")).toBeInTheDocument();
    expect(JSON.parse(window.localStorage.getItem("aviary.user.avery.pinnedSessions") ?? "[]")).toEqual([SCOPE]);
    expect(readPinnedSessions("avery")).toEqual([SCOPE]);
    expect(screen.getByTestId(`session-pin-${SESSION}`)).toHaveAttribute("aria-pressed", "true");

    await userEvent.click(pinned);
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("the thread"));

    await userEvent.click(within(screen.getByTestId("rail-pinned")).getByTestId(`pinned-unpin-${SESSION}`));
    await waitFor(() => expect(screen.queryByTestId("rail-pinned")).toBeNull());
    expect(screen.getByTestId(`session-pin-${SESSION}`)).toHaveAttribute("aria-pressed", "false");
    expect(readPinnedSessions("avery")).toEqual([]);
    expect(window.localStorage.getItem("aviary.user.avery.pinnedSessions")).toBeNull();
  });

  it("pins from the agent page and keeps the same state in the rail and on the card", async () => {
    renderApp(connect());
    await openCoralGroup();
    await userEvent.click(screen.getByTestId("agent-more-coral"));
    await screen.findByTestId("agent-page");
    const cardPin = await screen.findByTestId(`agent-session-pin-${SESSION}`);
    expect(cardPin).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(cardPin);

    expect(await screen.findByTestId("rail-pinned")).toBeInTheDocument();
    expect(screen.getByTestId("agent-page")).toBeInTheDocument();
    expect(screen.getByTestId(`agent-session-pin-${SESSION}`)).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId(`session-pin-${SESSION}`)).toHaveAttribute("aria-pressed", "true");
    expect(readPinnedSessions("avery")).toEqual([SCOPE]);

    await userEvent.click(screen.getByTestId(`agent-session-pin-${SESSION}`));
    await waitFor(() => expect(screen.queryByTestId("rail-pinned")).toBeNull());
    expect(screen.getByTestId(`agent-session-pin-${SESSION}`)).toHaveAttribute("aria-pressed", "false");
    expect(readPinnedSessions("avery")).toEqual([]);
  });

  it("restores a saved pin, gives a sensitive pinned chat the aura, and hides it in public mode", async () => {
    writePinnedSessions([SCOPE], "avery");
    const taggedSessions = {
      ...fixtureSessions,
      [KEY]: (fixtureSessions[KEY] ?? []).map((session) =>
        session.id === SESSION ? { ...session, tags: ["nsfw"] } : session,
      ),
    };
    renderApp(connect(taggedSessions));
    const shelf = await screen.findByTestId("rail-pinned");
    // restored even though the default open group is Fennel's, not Coral's
    expect(screen.queryByTestId(`session-${SESSION}`)).toBeNull();
    const pinned = within(shelf).getByTestId(`pinned-session-${SESSION}`);
    expect(pinned.querySelector(".avatar-aura")).not.toBeNull();

    await userEvent.dblClick(screen.getByTestId("rail-user-avatar"));
    await waitFor(() => expect(screen.queryByTestId("rail-pinned")).toBeNull());
    expect(readPinnedSessions("avery")).toEqual([SCOPE]);

    await userEvent.dblClick(screen.getByTestId("rail-user-avatar"));
    const restored = await screen.findByTestId("rail-pinned");
    expect(within(restored).getByTestId(`pinned-session-${SESSION}`).querySelector(".avatar-aura")).not.toBeNull();
  });
});

describe("Closing sessions — hover actions", () => {
  const RUNTIME = "aerie-main";
  const SESSION = "sess-main";
  const SCOPE = readKey("coral", RUNTIME, SESSION);
  const makeConnector = (sessions: Record<string, Session[]> = fixtureSessions) =>
    new FakeConnector(undefined, sessions, 0, undefined, { projections: true });
  const openCoralGroup = async () => {
    await screen.findByRole("navigation", { name: "agents" });
    if (!screen.queryByTestId(`session-${SESSION}`)) {
      await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    }
    await screen.findByTestId(`session-${SESSION}`);
  };

  it("closes a session from its rail row and persists the flag", async () => {
    const connector = makeConnector();
    renderApp(connector);
    await openCoralGroup();
    const close = screen.getByTestId(`session-close-${SESSION}`);
    expect(close).toHaveAccessibleName("close the thread");
    expect(close).toHaveTextContent("");
    expect(close.querySelector("svg")).toBeTruthy();
    await userEvent.click(close);
    await waitFor(() => expect(screen.queryByTestId(`session-${SESSION}`)).toBeNull());
    const rows = await connector.listSessions("coral", RUNTIME);
    expect(rows.find((session) => session.id === SESSION)?.closed).toBe(true);
  });

  it("closes from the agent page, reopens it, and keeps the rail in step", async () => {
    const connector = makeConnector();
    renderApp(connector);
    await openCoralGroup();
    await userEvent.click(screen.getByTestId("agent-more-coral"));
    await screen.findByTestId("agent-page");
    const close = await screen.findByTestId(`agent-session-close-${SESSION}`);
    expect(close).toHaveAccessibleName("close the thread");
    await userEvent.click(close);
    await waitFor(() => expect(screen.queryByTestId(`agent-session-${SESSION}`)).toBeNull());
    expect(screen.queryByTestId(`session-${SESSION}`)).toBeNull();

    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    const reopen = await screen.findByTestId(`agent-session-close-${SESSION}`);
    expect(reopen).toHaveAccessibleName("unclose the thread");
    expect(reopen).toHaveAttribute("title", "Reopen this session in the rail");
    await userEvent.click(reopen);
    await waitFor(() => expect(screen.getByTestId(`agent-session-close-${SESSION}`)).toHaveAccessibleName("close the thread"));
    expect(await screen.findByTestId(`session-${SESSION}`)).toBeInTheDocument();
  });

  it("closes from the pinned shelf, hides the row, and keeps the pin saved for reopening", async () => {
    writePinnedSessions([SCOPE], "avery");
    renderApp(makeConnector());
    const shelf = await screen.findByTestId("rail-pinned");
    const close = within(shelf).getByTestId(`pinned-close-${SESSION}`);
    expect(close).toHaveAccessibleName("close the thread");
    await userEvent.click(close);
    await waitFor(() => expect(screen.queryByTestId("rail-pinned")).toBeNull());
    expect(readPinnedSessions("avery")).toEqual([SCOPE]);

    await userEvent.click(screen.getByTestId("agent-more-coral"));
    await screen.findByTestId("agent-page");
    await userEvent.click(screen.getByRole("switch", { name: /closed/ }));
    await userEvent.click(await screen.findByTestId(`agent-session-close-${SESSION}`));
    const restored = await screen.findByTestId("rail-pinned");
    expect(within(restored).getByTestId(`pinned-session-${SESSION}`)).toBeInTheDocument();
  });
});

describe("Live roster and appearance", () => {
  it("adds a new agent and updates an avatar without a reload", async () => {
    const newSession: Session = {
      ...fixtureSessions["fennel/dsh-agent-host:9207"][0],
      id: "newbie-session",
      title: "fresh chat",
      primary: false,
    };
    const newAgent: Agent = (() => {
      const template = agents.find((agent) => agent.id === "fennel")!;
      const [runtime] = template.runtimes;
      return {
        id: "newbie",
        name: "Newbie",
        runtimes: [{ ...runtime, id: "r-new", instance: "newbie" }],
      };
    })();
    let roster: Agent[] = agents.map((agent) =>
      agent.id === "fennel"
        ? { ...agent, theme: { ...(agent.theme ?? {}), avatar: { image: "/api/agents/fennel/avatar?v=1" } } }
        : agent,
    );
    const base = new FakeConnector(
      undefined,
      { ...fixtureSessions, "newbie/r-new": [newSession] },
      0,
      undefined,
      { projections: true },
    );
    const connector = new Proxy(base, {
      get(target, prop, receiver) {
        if (prop === "listAgents") return async () => roster;
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as Connector;
    render(<App connector={connector} now={NOW} timing={{ pollMs: 20, settleMs: 50, clockTickMs: 1000, fleetPollMs: 20 }} />);
    await screen.findByRole("navigation", { name: "agents" });
    const railAvatar = () => within(screen.getByTestId("agent-fennel")).getByTestId("avatar-fennel").querySelector("img");
    expect(railAvatar()).toHaveAttribute("src", "/api/agents/fennel/avatar?v=1");

    // the agent changes its portrait: the next poll swaps the image URL in place
    roster = roster.map((agent) =>
      agent.id === "fennel"
        ? { ...agent, theme: { ...(agent.theme ?? {}), avatar: { image: "/api/agents/fennel/avatar?v=2" } } }
        : agent,
    );
    await waitFor(() => expect(railAvatar()).toHaveAttribute("src", "/api/agents/fennel/avatar?v=2"));

    // a new agent joins the roster; its row and its sessions appear without a reload
    roster = [...roster, newAgent];
    await waitFor(() => expect(screen.getByTestId("agent-newbie")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: /^Newbie/ }));
    expect(await screen.findByTestId("session-newbie-session")).toHaveTextContent("fresh chat");
  });
});

describe("Unread — what happened in a chat since you looked", () => {
  const RUNTIME = "dsh-agent-host:9207";
  // Fennel's two chats: the one the window opens on (a turn is running), and the one next to it
  const openId = "sess-0002";
  const leftId = "sess-0001";
  const FAST = { pollMs: 15, settleMs: 90, clockTickMs: 20 };
  const shaped = () => new FakeConnector(undefined, undefined, 0, undefined, { projections: true });
  const renderShaped = (connector: FakeConnector) => render(<App connector={connector} now={NOW} timing={FAST} />);
  /** coming back to the tab reads the fleet list at once: the same read the 5 s pace makes */
  const refreshList = () =>
    act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  const markOf = (id: string) => screen.queryByTestId(`unread-${id}`);
  const reply = (id: string, text: string) => ({ id, role: "assistant" as const, text });

  it("takes the chats it lists as read: a window that has just opened has nothing unread", async () => {
    renderShaped(shaped());
    await screen.findByRole("navigation", { name: "agents" });
    await screen.findByText("retire old-node in the yaml");
    await refreshList();
    expect(document.querySelector(".unread")).toBeNull();
    expect(document.title).toBe("Aviary");
  });

  it("takes the bridge's read marks on launch, not only when the window is next shown", async () => {
    const key = readKey("fennel", RUNTIME, leftId);
    const session = fixtureSessions[`fennel/${RUNTIME}`].find((item) => item.id === leftId)!;
    const last = [...session.items].reverse().find((item) => item.role === "assistant")!;
    const connector = shaped();
    // another window read it; this window's cache still has an old mark
    connector.reads = { [key]: { id: last.id, at: last.at, u: session.updatedAt } };
    window.localStorage.setItem("aviary.user.avery.reads", JSON.stringify({ [key]: { u: new Date(0).toISOString() } }));
    renderShaped(connector);
    await screen.findByRole("navigation", { name: "agents" });
    await screen.findByText("retire old-node in the yaml");
    await waitFor(() => expect(markOf(leftId)).toBeNull());
  });

  it("counts a reply that lands in the chat you left — on its row, its agent, the tab and the dock — until you open it", async () => {
    const setBadge = vi.fn();
    window.aviaryDesktop = { setBadge };
    try {
      const connector = shaped();
      renderShaped(connector);
      await screen.findByRole("navigation", { name: "agents" });
      // look at the other chat, then come back to the first
      await userEvent.click(await screen.findByTestId(`session-${leftId}`));
      await screen.findByText("Review your messages");
      await userEvent.click(screen.getByTestId(`session-${openId}`));
      await screen.findByText("retire old-node in the yaml");

      connector.write("fennel", RUNTIME, leftId, reply("a-reply", "a reply you have not seen"));
      await refreshList();
      await waitFor(() => expect(markOf(leftId)).toHaveTextContent("1"));
      expect(screen.getByTestId(`session-${leftId}`).querySelector(".row-title")).toHaveClass("is-unread");
      expect(screen.getByTestId("unread-fennel")).toHaveTextContent("1");
      // the chat that is open, in a window in front, is being read
      expect(markOf(openId)).toBeNull();
      expect(document.title).toBe("(1) Aviary");
      expect(setBadge).toHaveBeenLastCalledWith(expect.objectContaining({ unread: 1, unreadFresh: true }));

      await userEvent.click(screen.getByTestId(`session-${leftId}`));
      await screen.findByText("a reply you have not seen");
      await waitFor(() => expect(markOf(leftId)).toBeNull());
      await waitFor(() => expect(document.title).toBe("Aviary"));
    } finally {
      delete window.aviaryDesktop;
    }
  });

  it("does not read the open chat while the window is not in front, and catches up when it is", async () => {
    const connector = shaped();
    renderShaped(connector);
    await screen.findByRole("navigation", { name: "agents" });
    await screen.findByText("retire old-node in the yaml");

    // you look away, and the agent answers in the chat that is still open
    act(() => setWindowFront({ focused: false }));
    connector.write("fennel", RUNTIME, openId, reply("a-away", "said while you were away"));
    await refreshList();
    await waitFor(() => expect(markOf(openId)).toHaveTextContent("1"));

    act(() => setWindowFront({ focused: true }));
    await waitFor(() => expect(markOf(openId)).toBeNull());
  });

  it("marks a chat that changed without a new message, and does not count it", async () => {
    const connector = shaped();
    renderShaped(connector);
    await screen.findByText("retire old-node in the yaml");
    const scope = readKey("fennel", RUNTIME, leftId);
    await waitFor(() => {
      const marks = JSON.parse(window.localStorage.getItem("aviary.user.avery.reads") ?? "{}");
      expect(marks).toHaveProperty(scope);
    });

    // the turn you left ended in a tool result and no reply
    const read = vi.spyOn(connector, "getSession");
    connector.write("fennel", RUNTIME, leftId, { id: "tr-9", role: "tool", text: "", tool: { name: "result", state: "end", summary: "exit 1" } });
    await refreshList();
    await waitFor(() => expect(read).toHaveBeenCalledWith("fennel", RUNTIME, leftId));
    const probe = read.mock.results[read.mock.calls.findIndex(([, , id]) => id === leftId)];
    await act(async () => { await probe.value; });
    expect(markOf(leftId)).toHaveClass("unread-dot");
    expect(markOf(leftId)).not.toHaveTextContent(/\d/);
    expect(screen.getByTestId(`session-${leftId}`).querySelector(".row-title")).toHaveClass("is-unread");
    expect(screen.getByTestId("unread-fennel")).toHaveClass("unread-dot");
    expect(document.title).toBe("Aviary");
  });

  it("hands its marks to the bridge when the window is left, and takes the other windows' when it comes back", async () => {
    const connector = shaped();
    renderShaped(connector);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId(`session-${leftId}`));
    await screen.findByText("Review your messages");
    const key = readKey("fennel", RUNTIME, leftId);

    act(() => setWindowFront({ focused: false }));
    await waitFor(() => expect(connector.reads[key]).toMatchObject({ id: "i-4" }));

    // the phone read on while this window was away
    connector.reads = { ...connector.reads, [readKey("fennel", RUNTIME, openId)]: { id: "r-1", at: new Date().toISOString() } };
    act(() => setWindowFront({ focused: true }));
    await waitFor(() =>
      expect(JSON.parse(window.localStorage.getItem("aviary.user.avery.reads") ?? "{}")).toHaveProperty(readKey("fennel", RUNTIME, openId)),
    );
  });

  it("waits for the bridge's marks before taking a first look at a chat", async () => {
    const connector = shaped();
    const key = readKey("fennel", RUNTIME, leftId);
    // the bridge knows this chat has something unread; this browser has no cache for it yet
    connector.reads = { [key]: { u: new Date(0).toISOString() } };
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const slow = new Proxy(connector, {
      get(target, prop, receiver) {
        if (prop === "getReads") {
          return async () => {
            await gate;
            return target.reads;
          };
        }
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    }) as FakeConnector;

    renderShaped(slow);
    await screen.findByRole("navigation", { name: "agents" });
    await screen.findByText("retire old-node in the yaml");
    // a baseline here would write the row time as "read" and overwrite the bridge's older mark
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(markOf(leftId)).toBeNull();

    release();
    await waitFor(() => expect(markOf(leftId)).not.toBeNull());
  });
});
