import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PeoplePage } from "../src/components/PeoplePage";
import type { AdminPeople, AdminPerson } from "../src/types";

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
    expect(await screen.findByTestId("person-avery")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("person-blair"));
    fireEvent.click(screen.getByTestId("grant-fennel-read"));
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith("/grants/blair") && call.init?.method === "PUT")).toBe(true),
    );
    const put = calls.find((call) => call.url.endsWith("/grants/blair") && call.init?.method === "PUT");
    expect(JSON.parse(String(put?.init?.body))).toEqual({ caps: ["read"] });

    const email = screen.getByDisplayValue("blair@example.com");
    fireEvent.change(email, { target: { value: "blair@example.com" } });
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
      email: "blair@example.com",
    });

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
  });
});
