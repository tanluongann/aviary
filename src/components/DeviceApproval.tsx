// The browser half of native device sign-in. A Custom Tab / ASWebAuthenticationSession opens
// `/?device=CODE`; if the person is signed out this shows the ordinary door, which returns to this
// same URL after sign-in, then asks them to approve or deny the app. The app's device secret never
// reaches this page — only the short lookup code and the label the app supplied.

import { useEffect, useState } from "react";
import { Logo } from "../ui/Logo";
import { Icon } from "../ui/Icon";
import { SignIn } from "./SignIn";
import { platformLabel, type DeviceRequest } from "../lib/devices";

type Decision = "approve" | "deny";

function errorMessage(cause: unknown): string {
  return String((cause as Error | undefined)?.message ?? cause ?? "something went wrong");
}

export function DeviceApproval({ code }: { code: string }) {
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [request, setRequest] = useState<DeviceRequest | null | undefined>(undefined);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState<Decision>();
  const [decision, setDecision] = useState<Decision>();

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const me = await fetch("/api/me", { headers: { accept: "application/json" } });
        if (!live) return;
        if (me.status === 401) {
          setSignedIn(false);
          return;
        }
        if (!me.ok) throw new Error("could not check your sign-in");
        setSignedIn(true);
        const response = await fetch(`/api/devices/request?code=${encodeURIComponent(code)}`, {
          headers: { accept: "application/json" },
        });
        if (!live) return;
        if (response.status === 404) {
          setRequest(null);
          return;
        }
        const body = (await response.json().catch(() => ({}))) as DeviceRequest & { error?: string };
        if (!response.ok) throw new Error(body.error || "could not read this device request");
        setRequest(body);
      } catch (cause) {
        if (!live) return;
        setError(errorMessage(cause));
        setRequest(null);
      }
    })();
    return () => {
      live = false;
    };
  }, [code]);

  if (signedIn === false) return <SignIn />;

  const decide = async (choice: Decision) => {
    if (busy || !request) return;
    setBusy(choice);
    setError(undefined);
    try {
      const response = await fetch(`/api/devices/${choice}`, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify({ userCode: request.code }),
      });
      const body = (await response.json().catch(() => ({}))) as {
        request?: DeviceRequest;
        error?: string;
      };
      if (!response.ok) throw new Error(body.error || "could not update this device request");
      setDecision(choice);
      setRequest(
        body.request ?? {
          ...request,
          status: choice === "approve" ? "approved" : "denied",
        },
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(undefined);
    }
  };

  const status = decision === "approve" ? "approved" : decision === "deny" ? "denied" : request?.status;

  return (
    <main className="signin device-approval">
      <section className="signin-card" aria-label="device approval">
        <Logo />
        {signedIn === null || request === undefined ? (
          <>
            <header className="signin-intro">
              <h1 className="signin-title">Device sign-in</h1>
              <p className="signin-sub">Checking this device request…</p>
            </header>
            <p className="device-approval-loading" role="status">
              checking this device…
            </p>
          </>
        ) : request === null ? (
          <>
            <header className="signin-intro">
              <h1 className="signin-title">Device sign-in</h1>
              <p className="signin-sub">This sign-in request is not available.</p>
            </header>
            {error ? (
              <p className="signin-error" role="alert">
                {error}
              </p>
            ) : (
              <p className="device-approval-note">
                The code may have expired or already been used. Start again from the app to get a new code.
              </p>
            )}
            <a className="signin-action" href="/">
              Open Aviary
            </a>
          </>
        ) : status === "approved" ? (
          <>
            <header className="signin-intro">
              <h1 className="signin-title">Device approved</h1>
              <p className="signin-sub">You can return to the Aviary app now.</p>
            </header>
            <p className="device-approval-result" role="status" data-testid="device-result">
              <Icon name="check" size={16} />
              <span>{request.name} is signed in.</span>
            </p>
            <a className="signin-social" href="/">
              Open Aviary
            </a>
          </>
        ) : status === "denied" ? (
          <>
            <header className="signin-intro">
              <h1 className="signin-title">Device denied</h1>
              <p className="signin-sub">This device was not signed in.</p>
            </header>
            <p className="device-approval-result" role="status" data-testid="device-result">
              <Icon name="close" size={16} />
              <span>You can close this window.</span>
            </p>
            <a className="signin-social" href="/">
              Open Aviary
            </a>
          </>
        ) : status === "expired" ? (
          <>
            <header className="signin-intro">
              <h1 className="signin-title">Code expired</h1>
              <p className="signin-sub">This sign-in request is no longer valid.</p>
            </header>
            <p className="device-approval-note">
              Start again from the app to get a new code.
            </p>
            <a className="signin-action" href="/">
              Open Aviary
            </a>
          </>
        ) : (
          <>
            <header className="signin-intro">
              <h1 className="signin-title">Approve this device?</h1>
              <p className="signin-sub">
                A device is asking to sign in to Aviary as your account. Only approve if you started this
                sign-in.
              </p>
            </header>
            <div className="device-approval-card">
              <span className="device-approval-icon" aria-hidden="true">
                <Icon name="window" size={18} />
              </span>
              <span className="device-approval-main">
                <span className="device-approval-name" data-testid="device-name">
                  {request.name}
                </span>
                <span className="device-approval-meta">
                  {platformLabel(request.platform)} · <code data-testid="device-code">{request.code}</code>
                </span>
              </span>
            </div>
            <div className="device-approval-actions">
              <button
                type="button"
                className="signin-action"
                onClick={() => void decide("approve")}
                disabled={Boolean(busy)}
                data-testid="device-approve"
              >
                {busy === "approve" ? "approving…" : "Approve"}
              </button>
              <button
                type="button"
                className="signin-social device-approval-deny"
                onClick={() => void decide("deny")}
                disabled={Boolean(busy)}
                data-testid="device-deny"
              >
                {busy === "deny" ? "denying…" : "Deny"}
              </button>
            </div>
          </>
        )}
        {error && request !== null && (
          <p className="signin-error" role="alert">
            {error}
          </p>
        )}
      </section>
    </main>
  );
}
