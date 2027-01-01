// The separated administration console: its own full-window shell and navigation, embedding the
// migrated control-plane pages beside the communication sections.

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App";
import { AdminConsole } from "../src/components/AdminConsole";
import { AdminApp } from "../src/admin/AdminApp";
import type { AdminAgents, AdminPeople, A2AConsole, Me } from "../src/types";
import type { AdminSection } from "../src/lib/route";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";

const me: Me = {
  user: { id: "avery", name: "Avery Quinn", email: "avery@example.com", role: "admin" },
  preferences: {},
  auth: "oidc",
  passkeys: true,
};

const a2a: A2AConsole = {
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
  ],
  policy: {
    version: 1,
    enabled: true,
    owner: "avery",
    sharingMatrix: { owner: "avery", never_share: [], cells: [] },
    interests: {},
    externalPeers: [],
  },
  matrix: { rows: [{ from: "dusk", cells: [] }] },
  humans: [],
};

const people: AdminPeople = {
  people: [
    {
      id: "avery",
      name: "Avery Quinn",
      email: "avery@example.com",
      emailVerified: true,
      role: "admin",
      status: "active",
      bound: true,
      grants: [],
    },
  ],
  agents: [{ id: "dusk", name: "Dusk" }],
};

const agents: AdminAgents = {
  agents: [{ id: "dusk", name: "Dusk", source: "deployment", status: "active", runtimes: [] }],
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

afterEach(() => {
  delete window.aviaryDesktop;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const draw = (section: AdminSection = "overview", over: Partial<Parameters<typeof AdminConsole>[0]> = {}) =>
  render(
    <AdminConsole
      me={me}
      section={section}
      onSection={vi.fn()}
      onBack={vi.fn()}
      scheme="dark"
      onToggleScheme={vi.fn()}
      {...over}
    />,
  );

const adminFetch = async (input: string) => {
  const url = String(input);
  if (url === "/api/admin/a2a/console") return json(a2a);
  if (url === "/api/admin/agents") return json(agents);
  if (url === "/api/admin/people") return json(people);
  return json({});
};

describe("AdminConsole", () => {
  it("renders the overview, agents, users and access & interests navigation and a back control", async () => {
    vi.stubGlobal("fetch", adminFetch);
    const onSection = vi.fn();
    const onBack = vi.fn();
    const onToggleScheme = vi.fn();
    draw("overview", { onSection, onBack, onToggleScheme });

    const shell = screen.getByTestId("admin-console");
    expect(shell).toHaveClass("admin-shell");
    expect(within(shell).getByRole("heading", { name: "overview" })).toBeInTheDocument();
    const nav = within(shell).getByRole("navigation", { name: "administration sections" });
    for (const label of ["overview", "agents", "users", "operators", "access & interests"]) {
      expect(within(nav).getByRole("button", { name: label })).toBeInTheDocument();
    }
    expect(within(nav).queryByRole("button", { name: "roster" })).toBeNull();
    expect(within(nav).queryByRole("button", { name: "people & grants" })).toBeNull();
    expect(within(nav).getByTestId("admin-nav-overview")).toHaveAttribute("aria-current", "page");

    fireEvent.click(within(nav).getByTestId("admin-nav-access"));
    expect(onSection).toHaveBeenCalledWith("access");
    fireEvent.click(within(nav).getByTestId("admin-nav-users"));
    expect(onSection).toHaveBeenCalledWith("users");
    fireEvent.click(within(nav).getByTestId("admin-nav-operators"));
    expect(onSection).toHaveBeenCalledWith("operators");
    fireEvent.click(within(nav).getByTestId("admin-nav-agents"));
    expect(onSection).toHaveBeenCalledWith("agents");

    fireEvent.click(screen.getByTestId("admin-back"));
    expect(onBack).toHaveBeenCalled();
    fireEvent.click(screen.getByTestId("admin-scheme-toggle"));
    expect(onToggleScheme).toHaveBeenCalled();
    expect(await screen.findByTestId("admin-overview")).toBeInTheDocument();
  });

  it("collapses the side navigation to an icon strip and remembers the choice", async () => {
    vi.stubGlobal("fetch", adminFetch);
    try {
      const first = draw("overview");
      const shell = screen.getByTestId("admin-console");
      expect(shell).not.toHaveClass("is-side-collapsed");
      expect(screen.getByTestId("admin-side-collapse")).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByTestId("admin-nav-agents")).not.toHaveAttribute("title");

      fireEvent.click(screen.getByTestId("admin-side-collapse"));
      expect(shell).toHaveClass("is-side-collapsed");
      const expand = screen.getByTestId("admin-side-expand");
      expect(expand).toHaveAttribute("aria-expanded", "false");
      expect(expand).toHaveAttribute("aria-label", "expand sidebar");
      expect(screen.getByTestId("admin-nav-agents")).toHaveAttribute("title", "agents");
      expect(screen.getByRole("button", { name: "agents" })).toBeInTheDocument();
      expect(window.localStorage.getItem("aviary.user.avery.adminSideCollapsed")).toBe("1");

      // a fresh mount reads the remembered state
      first.unmount();
      draw("overview");
      expect(screen.getByTestId("admin-console")).toHaveClass("is-side-collapsed");
      fireEvent.click(screen.getByTestId("admin-side-expand"));
      expect(screen.getByTestId("admin-console")).not.toHaveClass("is-side-collapsed");
      expect(window.localStorage.getItem("aviary.user.avery.adminSideCollapsed")).toBeNull();
    } finally {
      window.localStorage.clear();
    }
  });

  it("shows the overview summary and links into the other sections", async () => {
    vi.stubGlobal("fetch", adminFetch);
    const onSection = vi.fn();
    draw("overview", { onSection });
    expect(await screen.findByTestId("admin-overview")).toBeInTheDocument();
    expect(screen.getByText("access pairs")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("overview-open-agents"));
    expect(onSection).toHaveBeenCalledWith("agents");
    fireEvent.click(screen.getByTestId("overview-open-users"));
    expect(onSection).toHaveBeenCalledWith("users");
    fireEvent.click(screen.getByTestId("overview-open-access"));
    expect(onSection).toHaveBeenCalledWith("access");
  });

  it("shows users and grants embedded, without the old settings header or close button", async () => {
    vi.stubGlobal("fetch", async () => json(people));
    draw("users");
    expect(await screen.findByTestId("person-avery")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "users" })).toBeInTheDocument();
    expect(screen.queryByTestId("people-close")).toBeNull();
  });

  it("keeps agent enrollment inside the agents section, behind one add-agent action", async () => {
    vi.stubGlobal("fetch", adminFetch);
    draw("agents");
    expect(await screen.findByTestId("agent-editor")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "runtime" })).toBeInTheDocument();
    // the list stays clean: the form is one dialog opened by the page's primary action
    expect(screen.queryByTestId("new-agent-add")).toBeNull();
    fireEvent.click(screen.getByTestId("new-agent-open"));
    expect(await screen.findByTestId("new-agent-add")).toBeInTheDocument();
    expect(screen.getByRole("dialog", { name: "add agent" })).toBeInTheDocument();
  });

  it("jumps from an agent's access slice to the full access & interests matrix", async () => {
    vi.stubGlobal("fetch", adminFetch);
    const onSection = vi.fn();
    draw("agents", { onSection });
    expect(await screen.findByTestId("agent-editor")).toBeInTheDocument();
    fireEvent.click(await screen.findByTestId("open-access-dusk"));
    expect(onSection).toHaveBeenCalledWith("access");
  });

  it("renders the combined access & interests matrix inside the console header", async () => {
    vi.stubGlobal("fetch", async () => json(a2a));
    draw("access");
    expect(screen.getByRole("heading", { name: "access & interests" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("a2a-matrix")).toBeInTheDocument());
  });

  it("opens the administration console in the browser from settings, never embedded in the client", async () => {
    vi.stubGlobal("fetch", adminFetch);
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("open-settings"));
    await userEvent.click(await screen.findByTestId("open-admin"));
    expect(open).toHaveBeenCalledWith(expect.stringMatching(/\/admin$/), "_blank", "noopener,noreferrer");
    // the client stays where it was: no full-window console replaces the app
    expect(screen.queryByTestId("admin-console")).toBeNull();
    expect(screen.getByTestId("settings")).toBeInTheDocument();
    expect(window.location.search).toBe("?view=settings");
  });

  it("hands the admin URL to the system browser from the macOS shell", async () => {
    vi.stubGlobal("fetch", adminFetch);
    const openExternal = vi.fn();
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    window.aviaryDesktop = { openExternal };
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("open-settings"));
    await userEvent.click(await screen.findByTestId("open-admin"));
    expect(openExternal).toHaveBeenCalledWith(expect.stringMatching(/\/admin$/));
    expect(open).not.toHaveBeenCalled();
  });

  it("runs the standalone admin app at /admin with its own section URL", async () => {
    vi.stubGlobal("fetch", adminFetch);
    window.history.replaceState(null, "", "/admin?section=users");
    render(<AdminApp me={me} />);
    expect(await screen.findByTestId("person-avery")).toBeInTheDocument();
    expect(screen.getByTestId("admin-console")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "users" })).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("admin-nav-overview"));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/admin"));
    expect(await screen.findByTestId("admin-overview")).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("admin-nav-access"));
    await waitFor(() => expect(window.location.pathname + window.location.search).toBe("/admin?section=access"));
    expect(await screen.findByTestId("a2a-matrix")).toBeInTheDocument();
  });
});
