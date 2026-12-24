// One page for the person and their preferences: identity, appearance, the rail's agents, passkeys,
// sign-out and (for an admin) the two management doors. It replaced the separate Settings and Profile
// pages on 2026-12-10 — one destination, the chat's full-width shape.

import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Settings } from "../src/components/Settings";
import type { Me } from "../src/types";

const me: Me = {
  user: {
    id: "avery",
    name: "Avery Quinn",
    email: "avery@example.com",
    role: "admin",
  },
  preferences: {},
  auth: "oidc",
  passkeys: true,
};

beforeEach(() => {
  // DevicesSection reads the person's native devices on mount; keep the unit tests off the network
  // (the devices test installs its own resolving fetch; a pending promise keeps the rest quiet).
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(() => undefined)) as unknown as typeof fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const draw = (over: Partial<Parameters<typeof Settings>[0]> = {}) =>
  render(
    <Settings
      me={me}
      schemeChoice={null}
      onScheme={vi.fn()}
      typeScale="md"
      onTypeScale={vi.fn()}
      accentHue={undefined}
      onAccentHue={vi.fn()}
      onClose={vi.fn()}
      {...over}
    />,
  );

describe("Settings — the account and preferences page", () => {
  it("shows the person, how they signed in, passkey setup, sign-out and the admin door", () => {
    draw({ onOpenAdmin: () => undefined });
    const page = screen.getByTestId("settings");
    expect(within(page).getByText("Avery Quinn")).toBeInTheDocument();
    expect(within(page).getByText("avery@example.com")).toBeInTheDocument();
    expect(within(page).getByText(/signed in with the identity provider/)).toBeInTheDocument();
    expect(screen.getByTestId("add-passkey")).toBeInTheDocument();
    expect(screen.getByTestId("settings-sign-out")).toBeInTheDocument();
    expect(screen.getByTestId("open-admin")).toBeInTheDocument();
    expect(screen.queryByTestId("open-people")).toBeNull();
    expect(screen.queryByTestId("open-agents")).toBeNull();
    expect(screen.queryByTestId("open-a2a-console")).toBeNull();
    expect(screen.getByTestId("downloads-link")).toHaveAttribute("href", "/downloads.html");
  });

  it("uses the shared section header component, with an icon, for every section title", () => {
    draw({ onOpenAdmin: () => undefined });
    for (const name of [
      "administration",
      "sign-in",
      "session",
      "notifications",
      "appearance",
      "voice",
      "agents in the left panel",
    ]) {
      const heading = screen.getByRole("heading", { name });
      expect(heading).toHaveClass("section-header");
      expect(heading.querySelector("svg.section-icon")).toBeTruthy();
    }
  });

  it("puts the administration door at the top of the left column, above sign-in and notifications", () => {
    draw({ onOpenAdmin: () => undefined });
    const columns = screen.getByTestId("settings").querySelectorAll(".settings-column");
    expect(columns).toHaveLength(2);
    const left = columns[0] as HTMLElement;
    const right = columns[1] as HTMLElement;
    expect(within(left).getByTestId("open-admin")).toBeInTheDocument();
    expect(within(right).queryByTestId("open-admin")).toBeNull();
    const account = left.querySelector(".settings-account") as HTMLElement;
    const administration = within(left).getByRole("heading", { name: "administration" });
    const signIn = within(left).getByRole("heading", { name: "sign-in" });
    const notifications = within(left).getByRole("heading", { name: "notifications" });
    expect(account.compareDocumentPosition(administration) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(administration.compareDocumentPosition(signIn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(signIn.compareDocumentPosition(notifications) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("draws agent visibility as a switch, not a ticked box with shown/hidden words", async () => {
    const onAgentVisible = vi.fn();
    draw({ agents: [{ id: "fennel", name: "Fennel", runtimes: [] }], onAgentVisible });
    const toggle = screen.getByRole("switch", { name: "show Fennel in the left panel" });
    expect(toggle).toBeChecked();
    expect(screen.queryByText(/^(shown|hidden)$/)).toBeNull();
    await userEvent.click(toggle);
    expect(onAgentVisible).toHaveBeenCalledWith("fennel", false);
  });

  it("keeps privacy at the bottom of the right column as a quiet private-mode switch", async () => {
    const onPrivacyMode = vi.fn();
    draw({ privacyMode: "private", onPrivacyMode });
    const columns = screen.getByTestId("settings").querySelectorAll(".settings-column");
    const right = columns[1] as HTMLElement;
    const toggle = within(right).getByRole("switch", { name: "private mode" });
    expect(toggle).toBeChecked();
    const sections = right.querySelectorAll("section");
    expect(sections[sections.length - 1]).toHaveAttribute("aria-label", "privacy");
    expect(screen.queryByTestId("privacy-private")).toBeNull();
    expect(screen.queryByTestId("privacy-public")).toBeNull();
    expect(within(right).getByText("private mode")).toBeInTheDocument();
    expect(within(right).queryByText(/NSFW|intimate/)).toBeNull();
    await userEvent.click(toggle);
    expect(onPrivacyMode).toHaveBeenCalledWith("public");
  });

  it("keeps the appearance and rail choices on the same page", () => {
    draw();
    expect(screen.getByTestId("scheme-system")).toBeInTheDocument();
    expect(screen.getByTestId("scale-md")).toBeInTheDocument();
    expect(screen.getByTestId("accent-default")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "appearance" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "agents in the left panel" })).toBeInTheDocument();
  });

  it("does not offer the admin console to a member", () => {
    draw({
      me: { ...me, user: { ...me.user, role: "member" } },
      onOpenAdmin: () => undefined,
    });
    expect(screen.queryByTestId("open-admin")).toBeNull();
    expect(screen.queryByRole("heading", { name: "administration" })).toBeNull();
  });

  it("has no sign-out when the development door is on", () => {
    draw({ me: { ...me, auth: "off" } });
    expect(screen.queryByTestId("settings-sign-out")).toBeNull();
    expect(screen.getByText(/the development door/)).toBeInTheDocument();
  });

  it("says when passkey setup is not available", () => {
    draw({ me: { ...me, passkeys: false } });
    expect(screen.queryByTestId("add-passkey")).toBeNull();
    expect(screen.getByText(/passkey setup is not configured/)).toBeInTheDocument();
  });

  it("says why a passkey cannot be made here instead of graying the button forever", async () => {
    // jsdom has no WebAuthn; the real failure this guards is an embedded browser with no prompt
    draw({ me: { ...me, auth: "better" } });
    await userEvent.click(screen.getByTestId("add-passkey"));
    expect(await screen.findByRole("alert")).toHaveTextContent("this browser cannot create a passkey");
    expect(screen.getByTestId("add-passkey")).toBeEnabled();
  });

  it("lists native devices and revokes one from settings", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method) calls.push(`${init.method} ${url}`);
        if (url === "/api/me/devices") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              devices: [
                {
                  id: "dev_phone",
                  name: "Pixel 9",
                  platform: "android",
                  createdAt: "2026-12-22T10:00:00.000Z",
                  lastSeenAt: null,
                  current: false,
                },
              ],
            }),
          } as Response;
        }
        if (url === "/api/me/devices/dev_phone" && init?.method === "DELETE") {
          return { ok: true, status: 200, json: async () => ({ revoked: "dev_phone" }) } as Response;
        }
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
    );
    try {
      draw();
      expect(await screen.findByText("Pixel 9")).toBeInTheDocument();
      expect(screen.getByRole("heading", { name: "devices" })).toBeInTheDocument();
      expect(screen.getByText(/Android/)).toBeInTheDocument();
      await userEvent.click(screen.getByTestId("device-revoke-dev_phone"));
      expect(await screen.findByTestId("settings-devices-empty")).toHaveTextContent("no native devices are signed in");
      expect(calls).toContain("DELETE /api/me/devices/dev_phone");
      expect(screen.getByText("Pixel 9 was signed out.")).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("sends the macOS app to a browser for passkeys, where the ceremony can run", async () => {
    window.aviaryDesktop = { platform: "darwin" };
    try {
      draw({ me: { ...me, auth: "better" } });
      expect(screen.getByText(/passkeys are created in a browser for now/)).toBeInTheDocument();
      await userEvent.click(screen.getByTestId("add-passkey"));
      expect(await screen.findByRole("alert")).toHaveTextContent("macOS app cannot create passkeys");
    } finally {
      delete window.aviaryDesktop;
    }
  });
});
