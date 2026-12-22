// The browser approval page for native device sign-in: a signed-out person sees the normal sign-in
// door (which returns to `?device=`), a signed-in person sees the app's label + short code and can
// approve or deny, and no app secret is ever on this page.

import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/authClient", () => ({
  authClient: {
    emailOtp: { sendVerificationOtp: vi.fn() },
    signIn: { emailOtp: vi.fn(), passkey: vi.fn(), social: vi.fn() },
    signOut: vi.fn(),
    passkey: { addPasskey: vi.fn() },
  },
}));

import { DeviceApproval } from "../src/components/DeviceApproval";

const json = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    statusText: "",
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

const pending = {
  code: "ABCD-EFGH",
  name: "Pixel 9",
  platform: "android",
  status: "pending" as const,
  requestedAt: "2026-12-22T10:00:00.000Z",
  expiresAt: "2026-12-22T10:10:00.000Z",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/");
});

describe("DeviceApproval", () => {
  it("shows the existing sign-in door when signed out, returning to the device URL", async () => {
    window.history.replaceState({}, "", "/?device=ABCD-EFGH");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/me") return json({ error: "sign in required" }, 401);
        if (url === "/api/auth-config") return json({ mode: "oidc" });
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
    );
    render(<DeviceApproval code="ABCD-EFGH" />);
    const signIn = await screen.findByRole("link", { name: "Sign in" });
    expect(signIn).toHaveAttribute(
      "href",
      `/api/auth/login?return_to=${encodeURIComponent("/?device=ABCD-EFGH")}`,
    );
  });

  it("shows the device label and code, approves, and never sends the app secret", async () => {
    const calls: { url: string; method?: string; body?: string }[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: typeof init?.body === "string" ? init.body : undefined });
        if (url === "/api/me") return json({ user: { id: "avery" } });
        if (url.startsWith("/api/devices/request?code=")) return json(pending);
        if (url === "/api/devices/approve" && init?.method === "POST") {
          return json({ status: "approved", request: { ...pending, status: "approved" }, interval: 2 });
        }
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
    );
    render(<DeviceApproval code="ABCD-EFGH" />);
    expect(await screen.findByTestId("device-name")).toHaveTextContent("Pixel 9");
    expect(screen.getByTestId("device-code")).toHaveTextContent("ABCD-EFGH");
    expect(screen.getByText(/Android/)).toBeInTheDocument();
    expect(screen.queryByText(/deviceCode/i)).toBeNull();
    await userEvent.click(screen.getByTestId("device-approve"));
    expect(await screen.findByTestId("device-result")).toHaveTextContent("Pixel 9 is signed in.");
    expect(screen.getByText(/Device approved/)).toBeInTheDocument();
    const approval = calls.find((entry) => entry.url === "/api/devices/approve");
    expect(approval?.method).toBe("POST");
    expect(JSON.parse(approval?.body ?? "{}")).toEqual({ userCode: "ABCD-EFGH" });
  });

  it("lets the person deny the request", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (init?.method) calls.push(`${init.method} ${url}`);
        if (url === "/api/me") return json({ user: { id: "avery" } });
        if (url.startsWith("/api/devices/request?code=")) return json({ ...pending, name: "iPhone", platform: "ios" });
        if (url === "/api/devices/deny" && init?.method === "POST") {
          return json({ status: "denied", request: { ...pending, name: "iPhone", platform: "ios", status: "denied" } });
        }
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
    );
    render(<DeviceApproval code="ABCD-EFGH" />);
    expect(await screen.findByTestId("device-name")).toHaveTextContent("iPhone");
    expect(screen.getByText(/iOS/)).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("device-deny"));
    expect(await screen.findByTestId("device-result")).toHaveTextContent("You can close this window.");
    expect(screen.getByText(/Device denied/)).toBeInTheDocument();
    expect(calls).toContain("POST /api/devices/deny");
  });

  it("explains an expired request and an approval race instead of failing silently", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/me") return json({ user: { id: "avery" } });
      if (url.startsWith("/api/devices/request?code=")) return json({ ...pending, status: "expired" });
      if (url === "/api/devices/approve" && init?.method === "POST") return json({}, 409);
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock as unknown as typeof fetch);
    const { unmount } = render(<DeviceApproval code="ABCD-EFGH" />);
    expect(await screen.findByText(/Code expired/)).toBeInTheDocument();
    expect(screen.getByText(/Start again from the app/)).toBeInTheDocument();
    unmount();

    const race = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/me") return json({ user: { id: "avery" } });
      if (url.startsWith("/api/devices/request?code=")) return json(pending);
      if (url === "/api/devices/approve" && init?.method === "POST") {
        return json({ error: "this device request was already handled" }, 409);
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", race as unknown as typeof fetch);
    render(<DeviceApproval code="ABCD-EFGH" />);
    await userEvent.click(await screen.findByTestId("device-approve"));
    expect(await screen.findByRole("alert")).toHaveTextContent("already handled");
    await waitFor(() => expect(screen.getByTestId("device-approve")).toBeEnabled());
  });

  it("says when the request is unknown", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/me") return json({ user: { id: "avery" } });
        if (url.startsWith("/api/devices/request?code=")) return json({ error: "no such device request" }, 404);
        throw new Error(`unexpected fetch ${url}`);
      }) as unknown as typeof fetch,
    );
    render(<DeviceApproval code="ZZZZ-ZZZZ" />);
    expect(await screen.findByText(/This sign-in request is not available/)).toBeInTheDocument();
    expect(screen.getByText(/expired or already been used/)).toBeInTheDocument();
  });
});
