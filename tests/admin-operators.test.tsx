// The external operators console: the create dialog, one-time claim link, token rotation and
// revocation, built from the same Users/Agents directory furniture.
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AdminConsole } from "../src/components/AdminConsole";
import type { AdminOperator, Me } from "../src/types";

const me: Me = {
  user: { id: "avery", name: "Avery Quinn", email: "avery@example.com", role: "admin" },
  preferences: {},
  auth: "oidc",
  passkeys: true,
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const scopes = ["bridge.read", "agents.manage", "fleet.manage", "access.manage"] as const;

const invitedOperator: AdminOperator = {
  id: "op_fennel",
  displayName: "Fennel (lab)",
  homeBridge: "https://aviary.example.com",
  homeAgent: "fennel",
  scopes: ["bridge.read", "agents.manage", "fleet.manage"],
  status: "invited",
  createdAt: "2027-01-01T10:00:00.000Z",
  createdBy: "avery",
  expiresAt: "2027-01-31T10:00:00.000Z",
  revokedAt: null,
  lastUsedAt: null,
  claimExpiresAt: "2027-01-01T11:00:00.000Z",
};

const activeOperator: AdminOperator = {
  ...invitedOperator,
  scopes: [...scopes],
  status: "active",
  claimedAt: "2027-01-01T10:05:00.000Z",
  lastUsedAt: "2027-01-01T10:10:00.000Z",
};

const draw = () =>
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

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AdminOperators", () => {
  it("invites an external operator with scopes and shows its one-time claim link", async () => {
    const posted: { path: string; body: any }[] = [];
    let operators: AdminOperator[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/operators" && method === "GET") {
        return json({ operators, scopes: [...scopes], defaults: { expiryDays: 30, maxExpiryDays: 90 } });
      }
      if (url === "/api/admin/operators/invite" && method === "POST") {
        const body = JSON.parse(String(init?.body ?? "{}"));
        posted.push({ path: url, body });
        operators = [invitedOperator];
        return json(
          {
            operator: invitedOperator,
            claimUrl: "http://127.0.0.1:4173/api/operators/claim#avoi_demo",
            claimExpiresAt: invitedOperator.claimExpiresAt,
          },
          201,
        );
      }
      return json({});
    });

    draw();
    expect(await screen.findByTestId("admin-operators-empty")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("new-operator-open"));
    expect(await screen.findByRole("dialog", { name: "invite external operator" })).toBeInTheDocument();

    await userEvent.type(screen.getByTestId("new-operator-name"), "Fennel (lab)");
    await userEvent.type(screen.getByTestId("new-operator-bridge"), "https://aviary.example.com");
    await userEvent.type(screen.getByTestId("new-operator-agent"), "fennel");
    // access.manage is unchecked in this invite; scopes stay explicit.
    await userEvent.click(screen.getByTestId("new-operator-scope-access.manage"));
    await userEvent.clear(screen.getByTestId("new-operator-expiry"));
    await userEvent.type(screen.getByTestId("new-operator-expiry"), "14");
    await userEvent.click(screen.getByTestId("new-operator-add"));

    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toMatchObject({
      displayName: "Fennel (lab)",
      homeBridge: "https://aviary.example.com",
      homeAgent: "fennel",
      scopes: ["bridge.read", "agents.manage", "fleet.manage"],
      expiresInDays: 14,
    });
    const link = await screen.findByTestId("operator-claim-link");
    expect(link).toHaveValue("http://127.0.0.1:4173/api/operators/claim#avoi_demo");
    expect(screen.getByTestId("operator-op_fennel")).toBeInTheDocument();
    expect(screen.getByText(/one time · expires/i)).toBeInTheDocument();
    expect(screen.getByText(/shown once, cannot be recalled/i)).toBeInTheDocument();
    expect(within(screen.getByTestId("operator-editor")).getByText("invited")).toBeInTheDocument();
  });

  it("rejects an empty name and an empty scope list before calling the API", async () => {
    const inviteCalls = vi.fn();
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/operators" && method === "GET") {
        return json({ operators: [], scopes: [...scopes], defaults: { expiryDays: 30, maxExpiryDays: 90 } });
      }
      inviteCalls();
      return json({});
    });

    draw();
    await screen.findByTestId("admin-operators-empty");
    await userEvent.click(screen.getByTestId("new-operator-open"));
    await userEvent.click(screen.getByTestId("new-operator-add"));
    expect(await screen.findByText("a display name is required")).toBeInTheDocument();
    expect(inviteCalls).not.toHaveBeenCalled();

    await userEvent.type(screen.getByTestId("new-operator-name"), "Fennel (lab)");
    for (const scope of scopes) {
      await userEvent.click(screen.getByTestId(`new-operator-scope-${scope}`));
    }
    await userEvent.click(screen.getByTestId("new-operator-add"));
    expect(await screen.findByText("choose at least one scope")).toBeInTheDocument();
    expect(inviteCalls).not.toHaveBeenCalled();
  });

  it("rotates a token once and revokes an active operator immediately", async () => {
    let operator: AdminOperator = { ...activeOperator };
    const calls: string[] = [];
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (url === "/api/admin/operators" && method === "GET") {
        return json({ operators: [operator], scopes: [...scopes], defaults: { expiryDays: 30, maxExpiryDays: 90 } });
      }
      if (url === "/api/admin/operators/op_fennel/rotate" && method === "POST") {
        return json({ operator, token: "avo_rotated_once" });
      }
      if (url === "/api/admin/operators/op_fennel" && method === "DELETE") {
        operator = { ...operator, status: "revoked", revokedAt: "2027-01-01T12:00:00.000Z" };
        return json({ revoked: true, operator });
      }
      return json({});
    });

    draw();
    expect(await screen.findByTestId("operator-op_fennel")).toBeInTheDocument();
    expect(screen.getByText(/last used/i)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("operator-rotate"));
    expect(await screen.findByTestId("operator-rotate-confirm")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("operator-rotate-confirm"));
    expect(await screen.findByTestId("operator-token")).toHaveValue("avo_rotated_once");
    expect(screen.getByText(/previous token stopped working/i)).toBeInTheDocument();

    await userEvent.click(screen.getByTestId("operator-revoke"));
    expect(await screen.findByTestId("operator-revoke-confirm")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("operator-revoke-confirm"));
    await waitFor(() => expect(screen.getByTestId("operator-revoked-note")).toBeInTheDocument());
    expect(calls).toContain("POST /api/admin/operators/op_fennel/rotate");
    expect(calls).toContain("DELETE /api/admin/operators/op_fennel");
    expect(screen.queryByTestId("operator-save")).toBeDisabled();
  });
});
