import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendVerificationOtp: vi.fn(),
  signInEmailOtp: vi.fn(),
}));

vi.mock("../src/lib/authClient", () => ({
  authClient: {
    emailOtp: { sendVerificationOtp: mocks.sendVerificationOtp },
    signIn: { emailOtp: mocks.signInEmailOtp, passkey: vi.fn(), social: vi.fn() },
    signOut: vi.fn(),
  },
}));

import { SignIn } from "../src/components/SignIn";

const json = (body: unknown, status = 200) =>
  ({
    ok: status < 400,
    status,
    statusText: "",
    json: async () => body,
    text: async () => JSON.stringify(body),
  }) as Response;

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("SignIn", () => {
  it("offers the local passkey and social doors", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        json({ mode: "better", passkeys: true, social: { github: true, google: true } }),
      ) as unknown as typeof fetch,
    );
    render(<SignIn />);
    expect(await screen.findByTestId("signin-passkey")).toBeInTheDocument();
    expect(screen.getByTestId("signin-github")).toBeInTheDocument();
    expect(screen.getByTestId("signin-google")).toBeInTheDocument();
    expect(screen.queryByTestId("signin-email")).toBeNull();
    const download = screen.getByTestId("signin-download");
    expect(download).toHaveAttribute("href", "/downloads.html");
    expect(download).toHaveAttribute("target", "_blank");
    expect(download).toHaveAccessibleName(/Download apps.*Android APK.*macOS DMG/);
  });

  it("says when this browser cannot use a passkey instead of waiting forever", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ mode: "better", passkeys: true })) as unknown as typeof fetch,
    );
    render(<SignIn />);
    await userEvent.click(await screen.findByTestId("signin-passkey"));
    expect(await screen.findByRole("alert")).toHaveTextContent("this browser cannot use passkeys");
    expect(screen.getByTestId("signin-passkey")).toBeEnabled();
  });

  it("offers an emailed six-digit code and signs in with it", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => json({ mode: "better", passkeys: true, email: true })) as unknown as typeof fetch,
    );
    mocks.sendVerificationOtp.mockResolvedValue({ data: { success: true }, error: null });
    mocks.signInEmailOtp.mockResolvedValue({
      data: null,
      error: { message: "Invalid OTP", code: "INVALID_OTP" },
    });
    render(<SignIn />);

    await userEvent.type(await screen.findByTestId("signin-email"), "luna@example.com");
    await userEvent.click(screen.getByTestId("signin-send-code"));
    expect(await screen.findByTestId("signin-code")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("luna@example.com");
    expect(mocks.sendVerificationOtp).toHaveBeenCalledWith({ email: "luna@example.com", type: "sign-in" });

    await userEvent.type(screen.getByTestId("signin-code"), "123456");
    await userEvent.click(screen.getByTestId("signin-verify"));
    expect(await screen.findByRole("alert")).toHaveTextContent("not right or has expired");
    expect(mocks.signInEmailOtp).toHaveBeenCalledWith({ email: "luna@example.com", otp: "123456" });

    await userEvent.click(screen.getByTestId("signin-change-email"));
    expect(await screen.findByTestId("signin-email")).toHaveValue("luna@example.com");
  });
});
