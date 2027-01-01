// The console's identity iconography: agents are robots, users are people, and the two never
// swap or leak into each other's rows, badges or navigation.
import { render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminConsole } from "../src/components/AdminConsole";
import { AdminListRow } from "../src/components/AdminUI";
import { AccessIdentity } from "../src/components/AdminAccessEditor";
import { AdminOverview } from "../src/components/AdminOverview";
import type { Me } from "../src/types";

const me: Me = {
  user: { id: "avery", name: "Avery Quinn", email: "avery@example.com", role: "admin" },
  preferences: {},
  auth: "oidc",
  passkeys: true,
};

const json = (body: unknown) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

const emptyConsole = {
  agents: [],
  policy: {
    version: 1,
    enabled: false,
    owner: "avery",
    sharingMatrix: { owner: "avery", cells: [], never_share: [] },
    interests: {},
    externalPeers: [],
  },
  matrix: { rows: [] },
  humans: [],
};

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const iconNames = (root: Element) =>
  [...root.querySelectorAll("svg[data-icon]")].map((node) => node.getAttribute("data-icon"));

describe("admin console identity icons", () => {
  it("uses the robot icon for agents and the person icon for users in the navigation", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/operators") {
        return json({ operators: [], scopes: ["bridge.read"], defaults: { expiryDays: 30, maxExpiryDays: 90 } });
      }
      return json({});
    });
    render(
      <AdminConsole
        me={me}
        section="operators"
        onSection={vi.fn()}
        onBack={vi.fn()}
        scheme="dark"
        onToggleScheme={vi.fn()}
      />,
    );
    const nav = screen.getByRole("navigation", { name: "administration sections" });
    expect(within(nav).getByTestId("admin-nav-agents").querySelector('svg[data-icon="robot"]')).not.toBeNull();
    expect(within(nav).getByTestId("admin-nav-agents").querySelector('svg[data-icon="person"]')).toBeNull();
    expect(within(nav).getByTestId("admin-nav-users").querySelector('svg[data-icon="person"]')).not.toBeNull();
    expect(within(nav).getByTestId("admin-nav-users").querySelector('svg[data-icon="robot"]')).toBeNull();
    expect(await screen.findByTestId("admin-operators-empty")).toBeInTheDocument();
  });

  it("uses the robot icon on the overview's agents card and the person icon on its users card", async () => {
    vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === "/api/admin/a2a/console") return json(emptyConsole);
      if (url === "/api/admin/agents") return json({ agents: [] });
      if (url === "/api/admin/people") return json({ people: [], agents: [] });
      return json({});
    });
    const { container } = render(<AdminOverview onSection={vi.fn()} />);
    await waitFor(() => expect(screen.getByTestId("admin-overview")).toBeInTheDocument());
    const icons = iconNames(container);
    expect(icons).toContain("robot");
    expect(icons).toContain("person");
    const agentsCard = screen.getByRole("heading", { name: "agents" }).closest("section");
    const usersCard = screen.getByRole("heading", { name: "users" }).closest("section");
    expect(agentsCard && iconNames(agentsCard)).toContain("robot");
    expect(agentsCard && iconNames(agentsCard)).not.toContain("person");
    expect(usersCard && iconNames(usersCard)).toContain("person");
    expect(usersCard && iconNames(usersCard)).not.toContain("robot");
  });

  it("draws the type glyph on an avatar without a picture, and keeps the picture when there is one", () => {
    const { container, rerender } = render(
      <AdminListRow
        avatar={{ name: "Fennel", seed: "fennel", kind: "agent" }}
        title="Fennel"
        onClick={vi.fn()}
      />,
    );
    expect(iconNames(container)).toContain("robot");
    expect(iconNames(container)).not.toContain("person");

    rerender(
      <AdminListRow
        avatar={{ name: "Avery", seed: "avery", kind: "human" }}
        title="Avery"
        onClick={vi.fn()}
      />,
    );
    expect(iconNames(container)).toContain("person");
    expect(iconNames(container)).not.toContain("robot");

    rerender(
      <AdminListRow
        avatar={{ name: "Fennel", seed: "fennel", kind: "agent", image: "/api/agents/fennel/avatar" }}
        title="Fennel"
        onClick={vi.fn()}
      />,
    );
    expect(container.querySelector("img")).not.toBeNull();
    expect(iconNames(container)).not.toContain("person");
  });

  it("tags agents with a robot and humans with a person in access identity blocks", () => {
    const { container, rerender } = render(
      <AccessIdentity participant={{ kind: "agent", id: "dusk", name: "Dusk" }} />,
    );
    const agentBadge = container.querySelector(".admin-badge.is-agent");
    expect(agentBadge?.textContent).toBe("agent");
    expect(agentBadge?.querySelector('svg[data-icon="robot"]')).not.toBeNull();
    expect(agentBadge?.querySelector('svg[data-icon="person"]')).toBeNull();
    expect(container.querySelector('.a2a-identity .avatar svg[data-icon="robot"]')).not.toBeNull();

    rerender(<AccessIdentity participant={{ kind: "human", id: "avery", name: "Avery" }} />);
    const humanBadge = container.querySelector(".admin-badge.is-human");
    expect(humanBadge?.textContent).toBe("human");
    expect(humanBadge?.querySelector('svg[data-icon="person"]')).not.toBeNull();
    expect(humanBadge?.querySelector('svg[data-icon="robot"]')).toBeNull();
    expect(container.querySelector('.a2a-identity .avatar svg[data-icon="person"]')).not.toBeNull();
  });
});
