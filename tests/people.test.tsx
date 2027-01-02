import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeoplePage } from "../src/components/PeoplePage";
import type { AdminPeople, AdminPerson, A2AConsole } from "../src/types";

const base: AdminPeople = {
  people: [
    {
      id: "avery",
      name: "Avery Quinn",
      email: "avery@example.com",
      emailVerified: true,
      role: "admin",
      status: "active",
      bound: true,
      online: true,
      grants: [{ agentId: "fennel", caps: ["read", "send", "decide", "admin"] }],
    },
    {
      id: "blair",
      name: "Blair Quinn",
      email: "blair@example.com",
      emailVerified: true,
      role: "member",
      status: "active",
      bound: false,
      online: false,
      grants: [],
    },
  ],
  agents: [{ id: "fennel", name: "Fennel" }],
};

const json = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    statusText: "",
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("PeoplePage", () => {
  it("loads people, toggles a grant, and saves a person", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === "/api/admin/people" && !init?.method) return json(base);
      if (url === "/api/admin/people/blair" && init?.method === "PATCH") {
        return json({ person: { ...base.people[1], email: "blair@example.com" } });
      }
      if (url.includes("/grants/") && init?.method === "PUT") {
        return json({ grant: { agentId: "fennel", caps: ["read"] } });
      }
      if (url.endsWith("/passkey-link") && init?.method === "POST") {
        return json({ link: "https://id.example/ui/login/login/passwordless/init?code=1", expiresIn: "3600s" });
      }
      return json({ error: "unexpected request" }, 500);
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);

    render(<PeoplePage onClose={() => undefined} />);
    const avery = await screen.findByTestId("person-avery");
    // the tenant admin's avatar carries the key mark; an ordinary member's does not
    expect(avery.querySelector(".admin-mark")).not.toBeNull();
    expect(screen.getByTestId("person-blair").querySelector(".admin-mark")).toBeNull();
    // connection status mirrors the Agents page: a presence dot and an online/offline pill
    expect(avery.querySelector(".presence.dot-on")).not.toBeNull();
    expect(avery).toHaveTextContent("online");
    expect(screen.getByTestId("person-blair").querySelector(".presence.dot-off")).not.toBeNull();
    expect(screen.getByTestId("person-blair")).toHaveTextContent("offline");

    fireEvent.click(screen.getByTestId("person-blair"));
    fireEvent.click(screen.getByTestId("grant-fennel-read"));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith("/grants/blair") && call.init?.method === "PUT")).toBe(true),
    );
    const put = calls.find((call) => call.url.endsWith("/grants/blair") && call.init?.method === "PUT");
    expect(JSON.parse(String(put?.init?.body))).toEqual({ caps: ["read"] });

    const email = screen.getByDisplayValue("blair@example.com");
    expect(screen.getByTestId("person-save")).toBeDisabled();
    fireEvent.change(email, { target: { value: "blair@new.example.com" } });
    fireEvent.click(screen.getByTestId("person-save"));
    await waitFor(() =>
      expect(
        calls.some((call) => call.url === "/api/admin/people/blair" && call.init?.method === "PATCH"),
      ).toBe(true),
    );
    const patch = calls.find(
      (call) => call.url === "/api/admin/people/blair" && call.init?.method === "PATCH",
    );
    expect(JSON.parse(String(patch?.init?.body))).toMatchObject({
      email: "blair@new.example.com",
    });
    // the saved notice is a floating toast layer, outside the page's layout flow
    expect((await screen.findByText("saved")).closest(".admin-toast-layer")).not.toBeNull();

    fireEvent.click(screen.getByTestId("person-passkey-link"));
    expect(await screen.findByTestId("passkey-link")).toHaveValue(
      "https://id.example/ui/login/login/passwordless/init?code=1",
    );
  });

  it("onboards a user in one dialog: creates the person, grants target agents and emails the sign-in link", async () => {
    const created: Array<Record<string, unknown>> = [];
    const withAvatar: AdminPeople = {
      ...base,
      people: base.people.map((person) =>
        person.id === "avery" ? { ...person, avatar: "https://id.example/avery.png" } : person,
      ),
    };
    let luna: AdminPerson | undefined;
    const listNow = (): AdminPeople => ({
      ...withAvatar,
      people: luna ? [...withAvatar.people, luna] : withAvatar.people,
    });
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (url === "/api/admin/people" && method === "GET") return json(listNow());
      if (url === "/api/admin/people" && method === "POST") {
        const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
        created.push(body);
        luna = {
          id: "luna",
          name: "Luna",
          email: "luna@example.com",
          emailVerified: false,
          role: "member",
          status: "active",
          bound: false,
          invitedAt: new Date().toISOString(),
          grants: body.agents ? [{ agentId: "fennel", caps: ["read", "send"] }] : [],
        };
        return json(
          {
            person: luna,
            signInLink: {
              link: "https://aviary.example/api/auth/magic-link/verify?token=abc",
              expiresIn: "30m",
              kind: "sign-in",
              emailed: true,
              to: "luna@example.com",
            },
          },
          201,
        );
      }
      return json({ error: "unexpected" }, 500);
    });

    render(<PeoplePage onClose={() => undefined} />);
    const avery = await screen.findByTestId("person-avery");
    expect(within(avery).getByTestId("avatar-avery").querySelector("img")).toHaveAttribute(
      "src",
      "https://id.example/avery.png",
    );

    fireEvent.change(screen.getByTestId("admin-user-search"), { target: { value: "blair" } });
    expect(screen.getByTestId("person-blair")).toBeInTheDocument();
    expect(screen.queryByTestId("person-avery")).toBeNull();
    fireEvent.change(screen.getByTestId("admin-user-search"), { target: { value: "nobody" } });
    expect(screen.getByText(/No users match/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "clear search" }));
    expect(await screen.findByTestId("person-avery")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("new-person-open"));
    const dialog = await screen.findByRole("dialog", { name: "add user" });
    expect(screen.queryByTestId("new-person-add")).toBeInTheDocument();
    fireEvent.change(within(dialog).getByTestId("new-person-name"), { target: { value: "Luna" } });
    fireEvent.change(within(dialog).getByTestId("new-person-email"), { target: { value: "luna@example.com" } });
    fireEvent.click(within(dialog).getByTestId("new-person-agent-fennel"));
    fireEvent.click(within(dialog).getByTestId("new-person-add"));
    await waitFor(() =>
      expect(created).toEqual([
        {
          id: "luna",
          name: "Luna",
          email: "luna@example.com",
          role: "member",
          agents: [{ agentId: "fennel" }],
          sendSignInLink: true,
        },
      ]),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "add user" })).toBeNull());
    expect(await screen.findByText("user added — sign-in link sent to luna@example.com")).toBeInTheDocument();
    expect(await screen.findByTestId("passkey-link")).toHaveValue(
      "https://aviary.example/api/auth/magic-link/verify?token=abc",
    );
    expect(await screen.findByText("email sent to luna@example.com — expires in 30m")).toBeInTheDocument();
    expect(screen.queryByText("not signed in")).toBeNull();
    expect(screen.getAllByText("invited").length).toBeGreaterThan(0);
  });

  it("shows why an email was not sent and keeps the link for copying", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/admin/people" && !init?.method) return json(base);
      if (url.endsWith("/passkey-link") && init?.method === "POST") {
        return json({
          link: "https://aviary.example/sign-in?token=copy-me",
          expiresIn: "30m",
          kind: "sign-in",
          emailed: false,
          to: "blair@example.com",
          emailError: "email is not configured on this bridge (AVIARY_EMAIL_BACKEND is not set)",
        });
      }
      return json({ error: "unexpected" }, 500);
    });
    render(<PeoplePage onClose={() => undefined} />);
    fireEvent.click(await screen.findByTestId("person-blair"));
    fireEvent.click(screen.getByTestId("person-passkey-link"));
    expect(await screen.findByTestId("passkey-link")).toHaveValue("https://aviary.example/sign-in?token=copy-me");
    expect(await screen.findByText(/email was not sent: email is not configured/)).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("person-passkey-copy"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://aviary.example/sign-in?token=copy-me"));
  });

  it("shows the person's own slices of the access & interests matrix, from and to them", async () => {
    const matrix: A2AConsole = {
      agents: [
        {
          id: "fennel",
          name: "Fennel",
          online: true,
          hasProfile: true,
          profile: { id: "fennel", role: "ops", introduction: "Runs the fleet.", skills: [], expertise: [] },
          interests: {},
        },
      ],
      humans: [
        { id: "avery", name: "Avery" },
        { id: "blair", name: "Blair" },
      ],
      policy: {
        version: 1,
        enabled: true,
        owner: "avery",
        sharingMatrix: {
          owner: "avery",
          never_share: [],
          cells: [
            { from_agent: "fennel", to: { user: "blair" } },
            { from_user: "blair", to: { user: "avery", agent: "fennel" } },
            { from_user: "blair", to: { user: "avery" } },
          ],
        },
        interests: {
          blair: { wantsFrom: { fennel: ["design"], avery: ["fleet"] } },
          fennel: { wantsFrom: { blair: ["review"] } },
        },
        externalPeers: [],
      },
      matrix: {
        rows: [
          {
            from: "fennel",
            cells: [
              { to: "blair", toKind: "human", outbound: { allowed: true }, canMessage: true },
              { to: "avery", toKind: "human", outbound: null, canMessage: false, reason: "no_matrix_cell" },
            ],
          },
          {
            from: "blair",
            fromKind: "human",
            cells: [
              { to: "fennel", toKind: "agent", outbound: { allowed: true }, canMessage: true },
              { to: "avery", toKind: "human", outbound: { allowed: true }, canMessage: true },
            ],
          },
          {
            from: "avery",
            fromKind: "human",
            cells: [
              { to: "blair", toKind: "human", outbound: null, canMessage: false, reason: "no_matrix_cell" },
              { to: "fennel", toKind: "agent", outbound: null, canMessage: false, reason: "no_matrix_cell" },
            ],
          },
        ],
      },
    };
    vi.stubGlobal("fetch", async (input: string | URL | Request) => {
      const url = String(input);
      if (url === "/api/admin/people") return json(base);
      if (url === "/api/admin/a2a/console") return json(matrix);
      return json({ error: "unexpected" }, 500);
    });
    const onOpenAccess = vi.fn();
    render(<PeoplePage onClose={() => undefined} onOpenAccess={onOpenAccess} />);
    fireEvent.click(await screen.findByTestId("person-blair"));

    const fromFennel = await screen.findByTestId("user-access-from-blair-fennel");
    expect(fromFennel).toHaveTextContent("access yes");
    expect(fromFennel).toHaveTextContent("interests: design");
    expect(fromFennel.querySelector(".admin-badge.is-agent")).toHaveTextContent("agent");
    expect(screen.getByTestId("user-access-from-blair-avery").querySelector(".admin-badge.is-human")).toHaveTextContent("human");
    expect(screen.getByTestId("user-access-from-blair-avery")).toHaveTextContent("access yes");
    expect(screen.getByTestId("user-access-from-blair-avery")).toHaveTextContent("interests: fleet");

    const toFennel = screen.getByTestId("user-access-to-blair-fennel");
    expect(toFennel).toHaveTextContent("access yes");
    expect(toFennel).toHaveTextContent("interests: review");
    expect(screen.getByTestId("user-access-to-blair-avery")).toHaveTextContent("access no");

    fireEvent.click(screen.getByTestId("open-access-blair"));
    expect(onOpenAccess).toHaveBeenCalled();
  });

  it("disables, re-enables and removes a user, while the last active admin stays protected", async () => {
    const status: Record<string, "active" | "disabled"> = { avery: "active", blair: "active" };
    let removed = false;
    const calls: Array<{ url: string; method: string; body: any }> = [];
    vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method, body });
      if (url === "/api/admin/people" && method === "GET") {
        return json({
          ...base,
          people: base.people
            .filter((person) => !removed || person.id !== "blair")
            .map((person) => ({ ...person, status: status[person.id] ?? person.status })),
        });
      }
      if (url === "/api/admin/people/blair" && method === "PATCH") {
        status.blair = body.status;
        return json({ person: { ...base.people[1], status: status.blair } });
      }
      if (url === "/api/admin/people/blair" && method === "DELETE") {
        removed = true;
        return json({ removed: true, id: "blair" });
      }
      if (url === "/api/admin/a2a/console") return json({ error: "unavailable" }, 500);
      return json({ error: "unexpected" }, 500);
    });
    render(<PeoplePage onClose={() => undefined} />);
    // avery is the only active admin: both status toggle and remove are disabled
    expect(await screen.findByTestId("person-avery")).toBeInTheDocument();
    expect(screen.getByTestId("person-active-toggle")).toBeDisabled();
    expect(screen.getByTestId("person-remove")).toBeDisabled();
    expect(screen.getByText(/last admin: promote another first/)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("person-blair"));
    expect(await screen.findByTestId("person-active-toggle")).toBeChecked();
    fireEvent.click(screen.getByTestId("person-active-toggle"));
    await waitFor(() =>
      expect(calls.find((call) => call.url === "/api/admin/people/blair" && call.method === "PATCH")?.body).toEqual({
        status: "disabled",
      }),
    );
    expect(await screen.findByText("user disabled")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("person-active-toggle")).not.toBeChecked());
    expect(screen.getByTestId("person-blair")).toHaveTextContent("disabled");

    fireEvent.click(screen.getByTestId("person-active-toggle"));
    await waitFor(() =>
      expect(calls.filter((call) => call.url === "/api/admin/people/blair" && call.method === "PATCH").at(-1)?.body).toEqual({
        status: "active",
      }),
    );
    expect(await screen.findByText("user enabled")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("person-remove"));
    expect(screen.getByRole("group", { name: "remove user" })).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("person-remove-cancel"));
    expect(screen.queryByTestId("person-remove-confirm")).toBeNull();
    fireEvent.click(screen.getByTestId("person-remove"));
    fireEvent.click(screen.getByTestId("person-remove-confirm"));
    await waitFor(() =>
      expect(calls.some((call) => call.url === "/api/admin/people/blair" && call.method === "DELETE")).toBe(true),
    );
    expect(await screen.findByText("user removed")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByTestId("person-blair")).toBeNull());
  });
});
