// The administration console surfaces: the merged roster (profiles, runtimes, onboarding links) and
// the combined access + interests matrix. Both write the admin APIs the hub enforces.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminAgents } from "../src/components/AdminAgents";
import { AdminMatrix } from "../src/components/AdminMatrix";
import type { AdminAgents as AdminAgentsData, A2AConsole, A2APolicy, A2APolicyPatch } from "../src/types";
import { normalizePolicy, patchPolicy } from "../server/a2a-policy.mjs";

const consoleData = (over: Partial<A2AConsole> = {}): A2AConsole => ({
  agents: [
    {
      id: "dusk",
      name: "Dusk",
      hue: 200,
      online: true,
      hasProfile: true,
      profile: { id: "dusk", role: "orchestrator", introduction: "Coordinates the fleet.", skills: ["planning"], expertise: ["strategy"] },
      interests: { wants: ["fleet"] },
    },
    {
      id: "willow",
      name: "Willow",
      hue: 260,
      online: false,
      hasProfile: true,
      profile: { id: "willow", role: "media agent", introduction: "Makes images.", skills: ["comfyui"], expertise: ["design"] },
      interests: { wants: ["design"] },
    },
  ],
  policy: {
    version: 1,
    enabled: true,
    owner: "avery",
    sharingMatrix: {
      owner: "avery",
      never_share: ["health"],
      cells: [{ from_agent: "dusk", to: { user: "avery", agent: "willow" } }],
    },
    interests: {
      dusk: { wants: ["fleet"], wantsFrom: { willow: ["design"] } },
      willow: { wants: ["design"] },
    },
    externalPeers: [],
  },
  matrix: {
    rows: [
      {
        from: "dusk",
        cells: [
          { to: "willow", outbound: { allowed: true }, canMessage: true },
        ],
      },
      {
        from: "willow",
        cells: [
          { to: "dusk", outbound: null, canMessage: false, reason: "no_matrix_cell" },
        ],
      },
    ],
  },
  humans: [
    { id: "avery", name: "Avery" },
    { id: "blair", name: "Blair" },
  ],
  ...over,
});

const adminAgents = (over: Partial<AdminAgentsData> = {}): AdminAgentsData => ({
  agents: [
    { id: "willow", name: "Willow", source: "deployment", status: "active", runtimes: [] },
    {
      id: "dusk",
      name: "Dusk",
      source: "registry",
      status: "active",
      runtimes: [
        {
          id: "dsh-dusk",
          status: "pending",
          kind: "dsh",
          host: "127.0.0.1",
          instance: "dusk",
          port: 8899,
          rpc: 8898,
          profile: "dusk",
          capabilities: ["sessions"],
          createdAt: "2026-12-10T00:00:00.000Z",
        },
      ],
    },
    { id: "echo", name: "Echo", source: "registry", status: "active", runtimes: [] },
  ],
  ...over,
});

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("AdminAgents", () => {
  it("edits a profile, accepts a pending runtime and mints an agent onboarding link", async () => {
    const calls: Array<{ url: string; method: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method ?? "GET", body });
      if (url === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (url === "/api/admin/agents") return jsonResponse(adminAgents());
      if (url.startsWith("/api/admin/a2a/roster/")) return jsonResponse({ profile: { ...body, id: "dusk" } });
      if (url.endsWith("/runtimes/dsh-dusk/accept") && init?.method === "POST") {
        return jsonResponse({ runtime: { id: "dsh-dusk", status: "active" } });
      }
      if (url.endsWith("/agents/echo/enrollments") && init?.method === "POST") {
        return jsonResponse({ link: "https://aviary.example/api/onboarding#token", expiresAt: Date.now() + 3600_000 }, 201);
      }
      return jsonResponse({});
    });

    render(<AdminAgents />);
    expect(await screen.findByTestId("admin-agents")).toBeInTheDocument();
    expect(await screen.findByTestId("agent-editor")).toBeInTheDocument();
    expect(screen.getByTestId("profile-role")).toHaveValue("orchestrator");
    expect(screen.getByTestId("accept-dsh-dusk")).toBeInTheDocument();

    fireEvent.change(screen.getByTestId("profile-role"), { target: { value: "fleet orchestrator" } });
    fireEvent.change(screen.getByTestId("profile-skills"), { target: { value: "planning, fleet-ops" } });
    fireEvent.click(screen.getByTestId("profile-save"));
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/admin/a2a/roster/dusk" && call.method === "PATCH")?.body).toMatchObject({
        role: "fleet orchestrator",
        skills: ["planning", "fleet-ops"],
      }),
    );
    expect(await screen.findByText("profile saved")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("accept-dsh-dusk"));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith("/runtimes/dsh-dusk/accept") && call.method === "POST")).toBe(true),
    );

    fireEvent.click(screen.getByTestId("agent-row-echo"));
    expect(await screen.findByTestId("enroll-echo")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("enroll-echo"));
    const link = await screen.findByTestId("enroll-link");
    expect(link).toHaveValue("https://aviary.example/api/onboarding#token");
    // the link is for the agent; no operator command with placeholder ports is shown
    expect(screen.queryByTestId("enroll-command")).toBeNull();
    expect(screen.getByText(/give this link to the agent/)).toBeInTheDocument();
  });

  it("creates an agent from a focused dialog and mints its onboarding link immediately", async () => {
    const created: Array<{ id: string; name: string }> = [];
    const enrollments: string[] = [];
    const withLuna = adminAgents();
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (url === "/api/admin/agents" && method === "GET") {
        return jsonResponse({
          ...withLuna,
          agents: [
            ...withLuna.agents,
            ...(created.length ? [{ id: "luna-scout", name: "Luna Scout", source: "registry" as const, status: "active" as const, runtimes: [], enrollment: { status: "ready" as const, createdAt: new Date().toISOString(), expiresAt: Date.now() + 3600_000 } }] : []),
          ],
        });
      }
      if (url === "/api/admin/agents" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as { id: string; name: string };
        created.push(body);
        return jsonResponse({ agent: { id: body.id, name: body.name } }, 201);
      }
      if (url.endsWith("/agents/luna-scout/enrollments") && method === "POST") {
        enrollments.push("luna-scout");
        return jsonResponse({ link: "https://aviary.example/api/onboarding#new-token", expiresAt: Date.now() + 3600_000 }, 201);
      }
      return jsonResponse({});
    });
    render(<AdminAgents />);
    await screen.findByTestId("agent-editor");
    expect(screen.queryByRole("dialog", { name: "add agent" })).toBeNull();
    fireEvent.click(screen.getByTestId("new-agent-open"));
    const dialog = await screen.findByRole("dialog", { name: "add agent" });
    expect(within(dialog).getByTestId("new-agent-add")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByTestId("new-agent-name"), { target: { value: "Luna Scout" } });
    fireEvent.click(within(dialog).getByTestId("new-agent-add"));
    await waitFor(() => expect(created).toEqual([{ id: "luna-scout", name: "Luna Scout" }]));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "add agent" })).toBeNull());
    expect(enrollments).toEqual(["luna-scout"]);
    expect(await screen.findByText("agent created — onboarding link ready")).toBeInTheDocument();
    expect(await screen.findByTestId("enroll-link")).toHaveValue("https://aviary.example/api/onboarding#new-token");
  });

  it("shows a waiting or expired onboarding link for an agent without a runtime", async () => {
    const waiting = adminAgents();
    waiting.agents = waiting.agents.map((agent) =>
      agent.id === "echo"
        ? { ...agent, enrollment: { status: "ready", createdAt: new Date().toISOString(), expiresAt: Date.now() + 3600_000 } }
        : agent,
    );
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (String(input) === "/api/admin/agents") return jsonResponse(waiting);
      return jsonResponse({});
    });
    render(<AdminAgents />);
    fireEvent.click(await screen.findByTestId("agent-row-echo"));
    expect(await screen.findByTestId("enroll-state-echo")).toHaveTextContent(/onboarding link waiting for the agent/);
    expect(screen.getByTestId("enroll-echo")).toHaveTextContent("new onboarding link");
  });

  it("filters the agent list by name, id or profile and offers a clear-search empty state", async () => {
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (String(input) === "/api/admin/agents") return jsonResponse(adminAgents());
      return jsonResponse({});
    });
    render(<AdminAgents />);
    await screen.findByTestId("agent-row-dusk");
    fireEvent.change(screen.getByTestId("admin-agent-search"), { target: { value: "echo" } });
    expect(screen.getByTestId("agent-row-echo")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-row-dusk")).toBeNull();
    fireEvent.change(screen.getByTestId("admin-agent-search"), { target: { value: "no-such-agent" } });
    expect(screen.getByText(/No agents match/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "clear search" }));
    expect(await screen.findByTestId("agent-row-dusk")).toBeInTheDocument();
    expect(screen.getByTestId("agent-row-willow")).toBeInTheDocument();
  });

  it("uses an agent portrait when the console payload carries one", async () => {
    const withAvatars = consoleData();
    withAvatars.agents = withAvatars.agents.map((agent) =>
      agent.id === "dusk" ? { ...agent, avatar: "/api/agents/dusk/avatar?v=7" } : agent,
    );
    const agentData = adminAgents();
    agentData.agents = agentData.agents.map((agent) =>
      agent.id === "dusk" ? { ...agent, hue: 200, avatar: "/api/agents/dusk/avatar?v=7" } : agent,
    );
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(withAvatars);
      if (String(input) === "/api/admin/agents") return jsonResponse(agentData);
      return jsonResponse({});
    });
    render(<AdminAgents />);
    const row = await screen.findByTestId("agent-row-dusk");
    expect(within(row).getByTestId("avatar-dusk").querySelector("img")).toHaveAttribute(
      "src",
      "/api/agents/dusk/avatar?v=7",
    );
    // the console carries the client's presence dot: dusk is online, willow is offline
    expect(row.querySelector(".presence")).toHaveClass("dot-on");
    const offline = await screen.findByTestId("agent-row-willow");
    expect(offline.querySelector(".presence")).toHaveClass("dot-off");
  });

  it("manages the admin switch on every agent and marks admins on the avatar", async () => {
    const trusted: Record<string, boolean> = { dusk: false, willow: false, ops: true };
    const calls: Array<{ url: string; method: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method ?? "GET", body });
      if (url === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (url === "/api/admin/agents" && init?.method === undefined) {
        return jsonResponse({
          agents: [
            ...adminAgents().agents.map((agent) => ({
              ...agent,
              admin: trusted[agent.id] ?? false,
            })),
            {
              id: "ops",
              name: "ops",
              source: "deployment",
              status: "active",
              admin: trusted.ops,
              deploymentToken: true,
              runtimes: [],
            },
          ],
        });
      }
      const patch = url.match(/^\/api\/admin\/agents\/([^/]+)$/);
      if (patch && init?.method === "PATCH") {
        const id = decodeURIComponent(patch[1]);
        trusted[id] = Boolean(body.admin);
        return jsonResponse({ agent: { id, admin: trusted[id] }, changed: true });
      }
      return jsonResponse({});
    });

    render(<AdminAgents />);
    const toggle = await screen.findByTestId("agent-admin");
    expect(toggle).not.toBeChecked();
    expect(screen.queryByTestId("deployment-service-accounts")).toBeNull();

    // a registry agent can be made an admin and back
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/admin/agents/dusk" && call.method === "PATCH")?.body).toEqual({
        admin: true,
      }),
    );
    expect(await screen.findByText("agent admin granted")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("agent-admin")).toBeChecked());
    expect(screen.getByTestId("agent-row-dusk")).toHaveTextContent("admin");
    await waitFor(() => expect(screen.getByTestId("agent-row-dusk").querySelector(".admin-mark")).not.toBeNull());

    fireEvent.click(screen.getByTestId("agent-admin"));
    await waitFor(() =>
      expect(calls.filter((call) => call.url === "/api/admin/agents/dusk").at(-1)?.body).toEqual({
        admin: false,
      }),
    );
    expect(await screen.findByText("agent admin revoked")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("agent-admin")).not.toBeChecked());
    await waitFor(() => expect(screen.getByTestId("agent-row-dusk").querySelector(".admin-mark")).toBeNull());

    // a deployment-roster agent has the same switch — no deployment-only message any more
    fireEvent.click(screen.getByTestId("agent-row-willow"));
    const willowToggle = await screen.findByTestId("agent-admin");
    expect(willowToggle).not.toBeChecked();
    expect(screen.queryByText(/names its trust/)).toBeNull();
    fireEvent.click(willowToggle);
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/admin/agents/willow" && call.method === "PATCH")?.body).toEqual({
        admin: true,
      }),
    );
    expect(await screen.findByText("agent admin granted")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("agent-admin")).toBeChecked());
    expect(screen.getByTestId("agent-row-willow")).toHaveTextContent("admin");

    // a deployment token account is a row like any other, not a read-only note in the list footer
    fireEvent.click(screen.getByTestId("agent-row-ops"));
    expect(await screen.findByTestId("agent-admin")).toBeChecked();
    expect(screen.getByTestId("agent-row-ops")).toHaveTextContent("admin");
    expect(screen.queryByTestId("deployment-service-accounts")).toBeNull();
  });

  it("disables, re-enables and removes an agent, while deployment roster agents stay disable-only", async () => {
    const status: Record<string, "active" | "disabled"> = { dusk: "active", willow: "active", echo: "active" };
    const removed = new Set<string>();
    const calls: Array<{ url: string; method: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (url === "/api/admin/agents" && method === "GET") {
        return jsonResponse({
          agents: [
            ...adminAgents().agents
              .filter((agent) => !removed.has(agent.id))
              .map((agent) => ({ ...agent, status: status[agent.id] ?? agent.status })),
            ...(removed.has("ops")
              ? []
              : [
                  {
                    id: "ops",
                    name: "Ops",
                    source: "deployment" as const,
                    status: "active" as const,
                    admin: true,
                    deploymentToken: true,
                    runtimes: [],
                  },
                ]),
          ],
        });
      }
      const agentRoute = url.match(/^\/api\/admin\/agents\/([^/]+)$/);
      if (agentRoute && method === "PATCH") {
        const id = decodeURIComponent(agentRoute[1]);
        if (body.status) status[id] = body.status;
        return jsonResponse({ agent: { id, status: status[id] }, changed: true });
      }
      if (agentRoute && method === "DELETE") {
        const id = decodeURIComponent(agentRoute[1]);
        removed.add(id);
        return jsonResponse({ removed: true, id });
      }
      return jsonResponse({});
    });

    render(<AdminAgents />);
    fireEvent.click(await screen.findByTestId("agent-row-echo"));
    expect(await screen.findByTestId("onboarding-steps")).toBeInTheDocument();

    // disable and re-enable
    fireEvent.click(screen.getByTestId("agent-active-toggle"));
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/admin/agents/echo" && call.method === "PATCH")?.body).toEqual({
        status: "disabled",
      }),
    );
    expect(await screen.findByText("agent disabled")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("agent-row-echo")).toHaveTextContent("disabled"));
    expect(screen.getByTestId("agent-active-toggle")).not.toBeChecked();

    fireEvent.click(screen.getByTestId("agent-active-toggle"));
    await waitFor(() =>
      expect(calls.filter((call) => call.url === "/api/admin/agents/echo" && call.method === "PATCH").at(-1)?.body).toEqual({
        status: "active",
      }),
    );
    expect(await screen.findByText("agent enabled")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("agent-active-toggle")).toBeChecked());

    // remove asks for confirmation inline before deleting a registry agent
    fireEvent.click(screen.getByTestId("agent-remove"));
    expect(screen.getByRole("group", { name: "remove agent" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("agent-remove-cancel"));
    expect(screen.queryByTestId("agent-remove-confirm")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-remove"));
    fireEvent.click(screen.getByTestId("agent-remove-confirm"));
    await waitFor(() => expect(calls.some((call) => call.url === "/api/admin/agents/echo" && call.method === "DELETE")).toBe(true));
    expect(await screen.findByText("agent removed")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("agent-row-echo")).toBeNull());

    // a deployment-roster agent offers disable but no remove button
    fireEvent.click(screen.getByTestId("agent-row-willow"));
    expect(await screen.findByTestId("agent-active-toggle")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-remove")).toBeNull();
    expect(screen.getByText(/disable only/)).toBeInTheDocument();

    // a deployment admin token account can be removed from the console
    fireEvent.click(screen.getByTestId("agent-row-ops"));
    fireEvent.click(await screen.findByTestId("agent-remove"));
    expect(screen.getByRole("group", { name: "remove account" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("agent-remove-confirm"));
    await waitFor(() =>
      expect(calls.some((call) => call.url === "/api/admin/agents/ops" && call.method === "DELETE")).toBe(true),
    );
    expect(await screen.findByText("agent removed")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("agent-row-ops")).toBeNull());
  });

  it("shows the onboarding link with copy-command and step progress", async () => {
    const calls: Array<{ url: string; method: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (url === "/api/admin/agents") return jsonResponse(adminAgents());
      if (url.endsWith("/agents/echo/enrollments") && method === "POST") {
        return jsonResponse({ link: "https://aviary.example/api/onboarding#token", expiresAt: Date.now() + 3600_000 }, 201);
      }
      return jsonResponse({});
    });
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    render(<AdminAgents />);
    fireEvent.click(await screen.findByTestId("agent-row-echo"));
    expect(screen.getByTestId("onboarding-steps")).toHaveTextContent("onboarding link");
    expect(screen.getByTestId("onboarding-steps")).toHaveTextContent("plugin installed & claimed");
    fireEvent.click(screen.getByTestId("enroll-echo"));
    expect(await screen.findByTestId("enroll-link")).toHaveValue("https://aviary.example/api/onboarding#token");
    fireEvent.click(screen.getByTestId("enroll-copy-command"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"https://aviary.example/api/onboarding#token"')));
    expect(screen.getByText(/give this link to the agent/)).toBeInTheDocument();
  });

  it("shows the agent's own slices of the access & interests matrix, from and to it", async () => {
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (String(input) === "/api/admin/agents") return jsonResponse(adminAgents());
      return jsonResponse({});
    });
    const openAccess = vi.fn();
    render(<AdminAgents onOpenAccess={openAccess} />);
    expect(await screen.findByTestId("agent-access-from-dusk")).toBeInTheDocument();
    // from dusk → willow: this cell exists and dusk expects "design" from willow
    const outBound = within(screen.getByTestId("agent-access-from-dusk")).getByTestId("agent-access-from-dusk-willow");
    expect(outBound).toHaveTextContent("access yes");
    expect(outBound).toHaveTextContent("interests: design");
    // the peer uses the standard identity block with a colored agent/human tag
    expect(outBound.querySelector(".a2a-identity .avatar")).not.toBeNull();
    expect(outBound.querySelector(".admin-badge.is-agent")).toHaveTextContent("agent");
    expect(screen.getByTestId("agent-access-from-dusk-avery").querySelector(".admin-badge.is-human")).toHaveTextContent("human");
    expect(within(screen.getByTestId("agent-access-from-dusk")).getByTestId("agent-access-from-dusk-avery")).toHaveTextContent(
      "access no",
    );
    // to dusk: willow → dusk has no cell in the fixture
    const inBound = within(screen.getByTestId("agent-access-to-dusk")).getByTestId("agent-access-to-dusk-willow");
    expect(inBound).toHaveTextContent("access no");
    expect(screen.getByTestId("agent-access-to-dusk")).toHaveTextContent("interests: none");

    // flipping to willow swaps the slices: dusk → willow is inbound now with dusk's interests
    fireEvent.click(screen.getByTestId("agent-row-willow"));
    const toWillow = await screen.findByTestId("agent-access-to-willow-dusk");
    expect(toWillow).toHaveTextContent("access yes");
    expect(toWillow).toHaveTextContent("interests: design");
    expect(within(screen.getByTestId("agent-access-from-willow")).getByTestId("agent-access-from-willow-dusk")).toHaveTextContent(
      "access no",
    );

    fireEvent.click(screen.getByTestId("open-access-willow"));
    expect(openAccess).toHaveBeenCalled();

    // an agent not yet in the matrix (no runtime) says so instead of showing empty slices
    fireEvent.click(screen.getByTestId("agent-row-echo"));
    expect(await screen.findByTestId("agent-access-empty")).toHaveTextContent(/not in the access matrix yet/);
  });

  it("edits a slice from its row popover with the shared matrix editor", async () => {
    const server = policyServer(consoleData().policy);
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/a2a/console") return jsonResponse(consoleData({ policy: server.get() }));
      if (url === "/api/admin/agents") return jsonResponse(adminAgents());
      return server.handle(url, init) ?? jsonResponse({});
    });
    render(<AdminAgents />);
    const outboundRow = await screen.findByTestId("agent-access-from-dusk-willow");
    fireEvent.click(outboundRow);
    const editor = await screen.findByTestId("cell-editor");
    // both directions live in one popover, each with a unidirectional arrow and avatars/names
    expect(editor).toHaveTextContent("allow dusk to message willow");
    expect(editor).toHaveTextContent("allow willow to message dusk");
    expect(editor).not.toHaveTextContent("dusk → willow");
    expect(editor).not.toHaveTextContent("↔");
    expect(editor).toHaveTextContent("→");
    expect(screen.getByText("willow expects from dusk")).toBeInTheDocument();
    expect(screen.getByText("dusk expects from willow")).toBeInTheDocument();
    expect(screen.getByTestId("cell-enabled")).toBeChecked();
    expect(screen.getByTestId("cell-enabled-reverse")).not.toBeChecked();
    expect(screen.getByTestId("interest-topics")).toHaveValue("");
    expect(screen.getByTestId("interest-topics-reverse")).toHaveValue("design");
    expect(editor.querySelector(".admin-badge.is-agent")).toHaveTextContent("agent");
    expect(editor.querySelector(".admin-badge.is-human")).toBeNull();

    // topic edit auto-saves through the same targeted PATCH as the matrix; the row follows
    fireEvent.change(screen.getByTestId("interest-topics-reverse"), { target: { value: "design, avatars" } });
    await waitFor(
      () => expect(server.edits.at(-1)).toEqual({ cells: [{ ...duskToWillow, interests: ["design", "avatars"] }] }),
      { timeout: 2000 },
    );
    await waitFor(() =>
      expect(screen.getByTestId("agent-access-from-dusk-willow")).toHaveTextContent("interests: design, avatars"),
    );

    // the inbound row edits the reverse edge (willow → dusk)
    fireEvent.click(screen.getByTestId("agent-access-to-dusk-willow"));
    await waitFor(() => expect(screen.getByTestId("cell-editor")).toHaveTextContent("allow willow to message dusk"));
    expect(screen.getByTestId("cell-enabled")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("cell-enabled"));
    await waitFor(() =>
      expect(server.edits.at(-1)).toEqual({
        cells: [{ from: { kind: "agent", id: "willow" }, to: { kind: "agent", id: "dusk" }, access: true }],
      }),
    );
    await waitFor(() => expect(screen.getByTestId("agent-access-to-dusk-willow")).toHaveTextContent("access yes"));
  });

  it("explains blocked slices: missing read grant and a disabled channel", async () => {
    const blocked = consoleData();
    blocked.policy = {
      ...blocked.policy,
      sharingMatrix: {
        ...blocked.policy.sharingMatrix,
        cells: [
          { from_agent: "dusk", to: { user: "avery", agent: "willow" } },
          { from_agent: "dusk", to: { user: "avery" } },
        ],
      },
      interests: { dusk: { wantsFrom: { willow: ["design"] } } },
    };
    blocked.matrix = {
      rows: [
        {
          from: "dusk",
          cells: [
            { to: "willow", toKind: "agent", outbound: { allowed: true }, canMessage: true },
            { to: "avery", toKind: "human", outbound: { allowed: true }, canMessage: false, reason: "no_read_grant" },
            { to: "blair", toKind: "human", outbound: null, canMessage: false, reason: "no_matrix_cell" },
          ],
        },
        { from: "willow", cells: [] },
        { from: "avery", cells: [] },
        { from: "blair", cells: [] },
      ],
    };
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(blocked);
      if (String(input) === "/api/admin/agents") return jsonResponse(adminAgents());
      return jsonResponse({});
    });
    render(<AdminAgents />);
    const toAvery = await screen.findByTestId("agent-access-from-dusk-avery");
    expect(toAvery).toHaveTextContent("access yes");
    expect(toAvery).toHaveTextContent("needs read access under Users");
    const toBlair = screen.getByTestId("agent-access-from-dusk-blair");
    expect(toBlair).toHaveTextContent("access no");
    expect(screen.queryByText(/communication channel is off/)).toBeNull();
  });

  it("shows the channel-off note on slices when the communication channel is disabled", async () => {
    const off = consoleData();
    off.policy = {
      ...off.policy,
      enabled: false,
      sharingMatrix: {
        ...off.policy.sharingMatrix,
        cells: [{ from_agent: "dusk", to: { user: "avery", agent: "willow" } }],
      },
      interests: {},
    };
    off.matrix = {
      rows: [
        {
          from: "dusk",
          cells: [
            { to: "willow", toKind: "agent", outbound: { allowed: true }, canMessage: false, reason: "a2a_disabled" },
            { to: "avery", toKind: "human", outbound: null, canMessage: false, reason: "a2a_disabled" },
            { to: "blair", toKind: "human", outbound: null, canMessage: false, reason: "a2a_disabled" },
          ],
        },
        { from: "willow", cells: [] },
        { from: "avery", cells: [] },
        { from: "blair", cells: [] },
      ],
    };
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(off);
      if (String(input) === "/api/admin/agents") return jsonResponse(adminAgents());
      return jsonResponse({});
    });
    render(<AdminAgents />);
    expect(await screen.findByText(/channel is off; messages are blocked/)).toBeInTheDocument();
    const outbound = screen.getByTestId("agent-access-from-dusk-willow");
    expect(outbound).toHaveTextContent("access yes");
    expect(outbound).toHaveTextContent("channel off");
  });

  it("disables the agent controls and hides presence for a disabled agent", async () => {
    const disabled = adminAgents();
    disabled.agents = disabled.agents.map((agent) =>
      agent.id === "dusk" || agent.id === "echo" ? { ...agent, status: "disabled" as const } : agent,
    );
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(consoleData());
      if (String(input) === "/api/admin/agents") return jsonResponse(disabled);
      return jsonResponse({});
    });
    render(<AdminAgents />);
    // dusk is online in the console feed, but disabled must still show the offline dot
    expect(await screen.findByTestId("agent-row-dusk")).toBeInTheDocument();
    expect(screen.getByTestId("agent-row-dusk").querySelector(".presence")).toHaveClass("dot-off");
    expect(screen.getByTestId("agent-row-dusk")).toHaveTextContent("disabled");
    expect(screen.getByTestId("agent-active-toggle")).not.toBeChecked();
    expect(screen.getByTestId("agent-admin")).toBeDisabled();

    fireEvent.click(screen.getByTestId("agent-row-echo"));
    expect(await screen.findByTestId("agent-access-empty")).toHaveTextContent(/disabled; re-enable to manage access/);
    expect(screen.getByTestId("enroll-echo")).toBeDisabled();
    expect(screen.getByText(/enable agent to create link/)).toBeInTheDocument();
  });

  it("renders expired, used and replaced onboarding link states", async () => {
    const cases: Array<["expired" | "used" | "revoked", RegExp]> = [
      ["expired", /last onboarding link expired/],
      ["used", /last onboarding link was used/],
      ["revoked", /last onboarding link was replaced/],
    ];
    for (const [status, pattern] of cases) {
      const data = adminAgents();
      data.agents = data.agents.map((agent) =>
        agent.id === "echo"
          ? {
              ...agent,
              enrollment: {
                status,
                createdAt: new Date().toISOString(),
                expiresAt: Date.now() - 1000,
                ...(status === "used" ? { usedAt: new Date().toISOString() } : {}),
              },
            }
          : agent,
      );
      vi.stubGlobal("fetch", async (input: string) => {
        if (String(input) === "/api/admin/a2a/console") return jsonResponse(consoleData());
        if (String(input) === "/api/admin/agents") return jsonResponse(data);
        return jsonResponse({});
      });
      const view = render(<AdminAgents />);
      fireEvent.click(await screen.findByTestId("agent-row-echo"));
      expect(await screen.findByTestId("enroll-state-echo")).toHaveTextContent(pattern);
      view.unmount();
    }
  });

  it("marks the onboarding steps complete when the runtime is connected and the avatar is set", async () => {
    const connected = consoleData();
    connected.agents = [
      ...connected.agents,
      {
        id: "echo",
        name: "Echo",
        hue: 40,
        online: true,
        hasProfile: false,
        profile: { id: "echo", role: "", introduction: "", skills: [], expertise: [] },
        interests: {},
      },
    ];
    const rows = adminAgents();
    rows.agents = rows.agents.map((agent) =>
      agent.id === "echo"
        ? {
            ...agent,
            avatar: "/api/agents/echo/avatar?v=1",
            runtimes: [
              {
                id: "dsh-echo",
                status: "active" as const,
                kind: "dsh",
                host: "127.0.0.1",
                instance: "echo",
                port: 0,
                rpc: 0,
                profile: "echo",
                capabilities: ["sessions"],
                createdAt: new Date().toISOString(),
              },
            ],
          }
        : agent,
    );
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(connected);
      if (String(input) === "/api/admin/agents") return jsonResponse(rows);
      return jsonResponse({});
    });
    render(<AdminAgents />);
    fireEvent.click(await screen.findByTestId("agent-row-echo"));
    const steps = await screen.findByTestId("onboarding-steps");
    expect(Array.from(steps.querySelectorAll("li")).map((li) => li.classList.contains("is-done"))).toEqual([
      true,
      true,
      true,
      true,
    ]);
    expect(screen.queryByTestId("enroll-echo")).toBeNull();
    expect(screen.getByTestId("disable-dsh-echo")).toBeInTheDocument();
  });
});

/** A policy endpoint that behaves like the bridge's: GET reads, PATCH applies a targeted edit. */
const policyServer = (initial: A2APolicy) => {
  let current = normalizePolicy(initial) as A2APolicy;
  const edits: A2APolicyPatch[] = [];
  const handle = (url: string, init?: RequestInit) => {
    if (url !== "/api/admin/a2a/policy") return undefined;
    if (init?.method === "PATCH") {
      const edit = JSON.parse(String(init.body)) as A2APolicyPatch;
      edits.push(edit);
      current = normalizePolicy(patchPolicy(current, edit)) as A2APolicy;
    }
    return jsonResponse({ policy: current });
  };
  return { edits, get: () => current, handle };
};

/** The stub the matrix talks to: the console reads the server's current policy. */
const matrixFetch = (server: ReturnType<typeof policyServer>) => async (input: string, init?: RequestInit) => {
  const url = String(input);
  if (url === "/api/admin/a2a/console") return jsonResponse(consoleData({ policy: server.get() }));
  return server.handle(url, init) ?? jsonResponse({});
};

const duskToWillow = { from: { kind: "agent", id: "dusk" }, to: { kind: "agent", id: "willow" } };

describe("AdminMatrix", () => {
  it("shows both cell categories, a hover summary, and auto-saves edits without a save button", async () => {
    const server = policyServer(consoleData().policy);
    vi.stubGlobal("fetch", matrixFetch(server));

    render(<AdminMatrix />);
    const cell = await screen.findByTestId("matrix-dusk-willow");
    expect(cell).toHaveTextContent("access yes");
    expect(cell).toHaveTextContent("interests 1");
    expect(screen.getByTestId("matrix-willow-dusk")).toHaveTextContent("access no");

    fireEvent.mouseEnter(cell);
    const summary = await screen.findByTestId("cell-summary");
    expect(summary).toHaveTextContent("dusk → willow");
    expect(summary).toHaveTextContent("access: yes");
    expect(summary).toHaveTextContent("interests: design — dusk expects from willow");
    fireEvent.mouseLeave(cell);
    expect(screen.queryByTestId("cell-summary")).toBeNull();

    fireEvent.click(cell);
    expect(await screen.findByTestId("cell-editor")).toBeInTheDocument();
    // the editor is a popover beside the cell, not a side panel consuming horizontal space
    expect(screen.queryByRole("complementary", { name: "cell editor" })).toBeNull();
    expect(screen.getByTestId("cell-editor")).toHaveClass("a2a-popover");
    expect(screen.getByTestId("cell-enabled")).toBeChecked();
    expect(screen.queryByTestId("cell-disposition")).toBeNull();
    expect(screen.queryByTestId("cell-tab-access")).toBeNull();
    expect(screen.queryByTestId("cell-tab-interests")).toBeNull();
    expect(screen.queryByTestId("cell-save")).toBeNull();
    // access and both expectation fields are in one panel
    expect(screen.getByTestId("interest-topics")).toHaveValue("");
    expect(screen.getByTestId("interest-topics-reverse")).toHaveValue("design");

    // typing applies after the short pause as one targeted edit; the access cell is not part of it
    fireEvent.change(screen.getByTestId("interest-topics-reverse"), { target: { value: "design, avatars" } });
    await waitFor(
      () => expect(server.edits).toEqual([{ cells: [{ ...duskToWillow, interests: ["design", "avatars"] }] }]),
      { timeout: 2000 },
    );
    expect(server.get().interests.dusk).toEqual({ wants: ["fleet"], wantsFrom: { willow: ["design", "avatars"] } });
    expect(server.get().sharingMatrix.cells[0]).toMatchObject({ from_agent: "dusk", to: { agent: "willow" } });

    // toggling access applies immediately, removes the edge, and the cell follows the stored policy
    fireEvent.click(screen.getByTestId("cell-enabled"));
    await waitFor(() => expect(server.get().sharingMatrix.cells).toEqual([]));
    expect(server.edits.at(-1)).toEqual({ cells: [{ ...duskToWillow, access: false }] });
    expect(screen.getByTestId("matrix-dusk-willow")).toHaveTextContent("access no");
  });

  it("sends every one of two quick toggles, so the last one wins", async () => {
    const server = policyServer(consoleData().policy);
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      if (String(input) === "/api/admin/a2a/policy" && init?.method === "PATCH") await gate;
      return matrixFetch(server)(input, init);
    });

    render(<AdminMatrix />);
    fireEvent.click(await screen.findByTestId("matrix-willow-dusk"));
    const toggle = await screen.findByTestId("cell-enabled");
    fireEvent.click(toggle);
    fireEvent.click(toggle);
    // Edits are serialized: the second goes out only once the first is answered — but it does go
    // out. Compared against the last answer instead of the pending intent, it would be dropped as
    // "unchanged" and the cell would stay on.
    expect(server.edits).toEqual([]);
    release();
    await waitFor(() => expect(server.edits.map((edit) => edit.cells?.[0]?.access)).toEqual([true, false]));
    await waitFor(() =>
      expect(server.get().sharingMatrix.cells.some((cell) => cell.from_agent === "willow")).toBe(false),
    );
    // the cell the fixture came with is untouched by edits to another one
    expect(server.get().sharingMatrix.cells).toHaveLength(1);
    expect(screen.getByTestId("matrix-willow-dusk")).toHaveTextContent("access no");
  });

  it("includes users as matrix rows and columns and saves H2A and H2H cells", async () => {
    const server = policyServer(consoleData().policy);
    vi.stubGlobal("fetch", matrixFetch(server));

    render(<AdminMatrix />);
    expect(await screen.findByTestId("matrix-avery-willow")).toBeInTheDocument();
    expect(screen.getByTestId("matrix-willow-avery")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("matrix-avery-blair"));
    expect(await screen.findByTestId("cell-enabled")).not.toBeChecked();
    fireEvent.click(screen.getByTestId("cell-enabled"));
    await waitFor(() => expect(server.edits.at(-1)).toEqual({
      cells: [{ from: { kind: "human", id: "avery" }, to: { kind: "human", id: "blair" }, access: true }],
    }));
    expect(server.get().sharingMatrix.cells).toContainEqual({ from_user: "avery", to: { user: "blair" } });

    fireEvent.click(screen.getByTestId("matrix-avery-willow"));
    await waitFor(() => expect(screen.getByTestId("cell-editor")).toHaveTextContent("allow avery to message willow"));
    if (!(screen.getByTestId("cell-enabled") as HTMLInputElement).checked) {
      fireEvent.click(screen.getByTestId("cell-enabled"));
    }
    await waitFor(() =>
      expect(server.get().sharingMatrix.cells).toContainEqual({
        from_user: "avery",
        to: { user: "avery", agent: "willow" },
      }),
    );
  });

  it("says when an access edge to a person cannot yet carry the agent's line", async () => {
    const base = consoleData().policy;
    const policy = { ...base, sharingMatrix: { ...base.sharingMatrix, cells: [{ from_agent: "dusk", to: { user: "avery" } }] } };
    vi.stubGlobal(
      "fetch",
      async (input: string) =>
        String(input) === "/api/admin/a2a/console"
          ? jsonResponse(
              consoleData({
                policy,
                matrix: {
                  rows: [
                    {
                      from: "dusk",
                      cells: [{ to: "avery", toKind: "human", outbound: { allowed: true }, canMessage: false, reason: "no_read_grant" }],
                    },
                  ],
                },
              }),
            )
          : jsonResponse({ policy }),
    );

    render(<AdminMatrix />);
    // The cell is still the access edge, and that edge is on; what it cannot do yet is said beside it.
    const cell = await screen.findByTestId("matrix-dusk-avery");
    expect(cell).toHaveTextContent("access yes");
    fireEvent.mouseEnter(cell);
    expect(await screen.findByTestId("cell-summary")).toHaveTextContent("access: yes — avery cannot read dusk yet (grant it under Users)");
    fireEvent.click(cell);
    expect(await screen.findByTestId("cell-editor")).toHaveTextContent("allow dusk to message avery");
    expect(screen.getByTestId("cell-held")).toHaveTextContent("grant access under Users");

    // A cell with nothing held has no such line.
    fireEvent.click(screen.getByTestId("matrix-dusk-willow"));
    await waitFor(() => expect(screen.getByTestId("cell-editor")).toHaveTextContent("allow dusk to message willow"));
    expect(screen.queryByTestId("cell-held")).toBeNull();
  });

  it("uses participant avatars in the matrix headers when the console payload carries them", async () => {
    const data = consoleData();
    data.agents = data.agents.map((agent) =>
      agent.id === "dusk" ? { ...agent, avatar: "/api/agents/dusk/avatar?v=3" } : agent,
    );
    data.humans = data.humans.map((human) =>
      human.id === "avery" ? { ...human, avatar: "https://id.example/avery.png" } : human,
    );
    vi.stubGlobal("fetch", async (input: string) => {
      if (String(input) === "/api/admin/a2a/console") return jsonResponse(data);
      return jsonResponse({});
    });
    render(<AdminMatrix />);
    await screen.findByTestId("a2a-matrix");
    expect(screen.getAllByTestId("avatar-agent-dusk")[0].querySelector("img")).toHaveAttribute(
      "src",
      "/api/agents/dusk/avatar?v=3",
    );
    expect(screen.getAllByTestId("avatar-human-avery")[0].querySelector("img")).toHaveAttribute(
      "src",
      "https://id.example/avery.png",
    );
    // headers use the shared identity block with colored kind tags
    const table = screen.getByTestId("a2a-matrix");
    expect(within(table).getAllByText("human").length).toBeGreaterThan(0);
    expect(within(table).getAllByText("agent").length).toBeGreaterThan(0);
  });

  it("clears an interest cell and edits never-share topics", async () => {
    const server = policyServer(consoleData().policy);
    vi.stubGlobal("fetch", matrixFetch(server));

    render(<AdminMatrix />);
    expect(await screen.findByTestId("never-share")).toHaveValue("health");
    expect(screen.queryByTestId("never-share-save")).toBeNull();
    fireEvent.change(screen.getByTestId("never-share"), { target: { value: "health, finances" } });
    fireEvent.blur(screen.getByTestId("never-share"));
    await waitFor(() => expect(server.edits).toEqual([{ neverShare: ["health", "finances"] }]));
    expect(server.get().sharingMatrix.never_share).toEqual(["health", "finances"]);

    fireEvent.click(screen.getByTestId("matrix-dusk-willow"));
    fireEvent.click(await screen.findByTestId("cell-enabled"));
    await waitFor(() => expect(server.get().sharingMatrix.cells).toEqual([]));
    const topics = await screen.findByTestId("interest-topics-reverse");
    fireEvent.change(topics, { target: { value: "  " } });
    fireEvent.blur(topics);
    await waitFor(() => expect(server.edits.at(-1)).toEqual({ cells: [{ ...duskToWillow, interests: [] }] }));
    expect(server.get().interests.dusk).toEqual({ wants: ["fleet"] });
    expect(server.get().sharingMatrix.cells).toEqual([]);
  });
});
