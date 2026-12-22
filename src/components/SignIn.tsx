// The signed-out door. With the local provider, Aviary hosts the whole ceremony: passkeys are created
// and asserted on this origin (1Password saves them for this site), a six-digit code can be emailed
// instead (the door that works inside the desktop shell), and GitHub/Google are the optional social
// doors. There is no external identity-provider page.
import { useEffect, useState, type FormEvent } from "react";
import { browserSupportsWebAuthn, WebAuthnAbortService } from "@simplewebauthn/browser";
import { Logo } from "../ui/Logo";
import { Icon } from "../ui/Icon";
import { authClient } from "../lib/authClient";

type AuthConfig = {
  mode: "better" | "oidc" | "off";
  passkeys?: boolean;
  email?: boolean;
  social?: { github?: boolean; google?: boolean };
};

export function SignIn() {
  const [config, setConfig] = useState<AuthConfig>();
  const [busy, setBusy] = useState<"passkey" | "github" | "google" | "send-code" | "verify-code">();
  const [error, setError] = useState<string>();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const returnTo = `${window.location.pathname}${window.location.search}`;
  const showEmail = config?.email === true;

  useEffect(() => {
    let live = true;
    fetch("/api/auth-config", { headers: { accept: "application/json" } })
      .then(async (response) => (response.ok ? ((await response.json()) as AuthConfig) : { mode: "oidc" as const }))
      .then((next) => {
        if (live) setConfig(next);
      })
      .catch(() => {
        if (live) setConfig({ mode: "oidc" });
      });
    return () => {
      live = false;
    };
  }, []);

  const passkey = async () => {
    setBusy("passkey");
    setError(undefined);
    let timer: number | undefined;
    const alternative = config?.email ? "try an email code instead" : "use a one-time sign-in link";
    try {
      if (!browserSupportsWebAuthn()) {
        throw new Error(`this browser cannot use passkeys — ${alternative}`);
      }
      const result = await Promise.race([
        authClient.signIn.passkey(),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(() => {
            // No prompt and no credential can leave the browser waiting forever; abort so the button
            // returns and the person gets a reason instead of a grey "waiting" label.
            WebAuthnAbortService.cancelCeremony();
            reject(new Error(`no passkey prompt appeared — this device may not have an Aviary passkey; ${alternative}`));
          }, 60_000);
        }),
      ]);
      if (result.error) throw new Error(result.error.message || "no passkey was used");
      window.location.reload();
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
      setBusy(undefined);
    } finally {
      if (timer !== undefined) window.clearTimeout(timer);
    }
  };

  const social = async (provider: "github" | "google") => {
    setBusy(provider);
    setError(undefined);
    try {
      await authClient.signIn.social({ provider, callbackURL: returnTo });
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
      setBusy(undefined);
    }
  };

  const sendCode = async (event?: FormEvent) => {
    event?.preventDefault();
    const address = email.trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address)) {
      setError("enter a valid email address");
      return;
    }
    setBusy("send-code");
    setError(undefined);
    try {
      const result = await authClient.emailOtp.sendVerificationOtp({ email: address, type: "sign-in" });
      if (result.error) throw new Error(result.error.message || "could not send a code");
      setEmail(address);
      setCode("");
      setCodeSent(true);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(undefined);
    }
  };

  const verifyCode = async (event?: FormEvent) => {
    event?.preventDefault();
    if (code.length !== 6) {
      setError("enter the 6-digit code from the email");
      return;
    }
    setBusy("verify-code");
    setError(undefined);
    try {
      const result = await authClient.signIn.emailOtp({ email, otp: code });
      if (result.error) {
        const message = result.error.message || "";
        throw new Error(
          /invalid otp|otp expired|too many attempts/i.test(message)
            ? "that code is not right or has expired — check the email or send a new code"
            : message || "that code did not work — try again",
        );
      }
      window.location.reload();
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
      setBusy(undefined);
    }
  };

  // assume the local door until the config lands; an OIDC deployment swaps in its link a moment later
  const better = config ? config.mode === "better" : true;
  const hasSocial = Boolean(config?.social?.github || config?.social?.google);
  const showPasskey = config?.passkeys !== false;

  return (
    <main className="signin">
      <section className="signin-card" aria-label="sign in">
        <Logo />
        <header className="signin-intro">
          <h1 className="signin-title">Welcome back</h1>
          <p className="signin-sub">Sign in to Aviary.</p>
        </header>

        {better ? (
          <div className="signin-choices">
            {config?.social?.github && (
              <button
                type="button"
                className="signin-social"
                onClick={() => void social("github")}
                disabled={Boolean(busy)}
                data-testid="signin-github"
              >
                {busy === "github" ? "opening GitHub…" : "Continue with GitHub"}
              </button>
            )}
            {config?.social?.google && (
              <button
                type="button"
                className="signin-social"
                onClick={() => void social("google")}
                disabled={Boolean(busy)}
                data-testid="signin-google"
              >
                {busy === "google" ? "opening Google…" : "Continue with Google"}
              </button>
            )}
            {hasSocial && showPasskey && (
              <div className="signin-divider" aria-hidden="true">
                <span>or</span>
              </div>
            )}
            {showPasskey && (
              <button
                type="button"
                className="signin-action"
                onClick={() => void passkey()}
                disabled={!config || Boolean(busy)}
                data-testid="signin-passkey"
              >
                <Icon name="key" size={15} />
                {busy === "passkey" ? "waiting for your passkey…" : "Sign in with a passkey"}
              </button>
            )}
            {showEmail && (hasSocial || showPasskey) && (
              <div className="signin-divider" aria-hidden="true">
                <span>or</span>
              </div>
            )}
            {showEmail &&
              (codeSent ? (
                <form className="signin-email" onSubmit={(event) => void verifyCode(event)}>
                  <p className="signin-code-hint" role="status">
                    If <strong>{email}</strong> has an Aviary account, a 6-digit code is on its way. Enter it below.
                  </p>
                  <input
                    className="signin-field signin-code-field"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    pattern="[0-9]*"
                    maxLength={6}
                    placeholder="000000"
                    aria-label="6-digit sign-in code"
                    value={code}
                    onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
                    disabled={Boolean(busy)}
                    autoFocus
                    data-testid="signin-code"
                  />
                  <button
                    type="submit"
                    className="signin-action"
                    disabled={Boolean(busy) || code.length !== 6}
                    data-testid="signin-verify"
                  >
                    {busy === "verify-code" ? "signing in…" : "Sign in"}
                  </button>
                  <div className="signin-links">
                    <button
                      type="button"
                      className="signin-link"
                      onClick={() => void sendCode()}
                      disabled={Boolean(busy)}
                      data-testid="signin-resend"
                    >
                      send a new code
                    </button>
                    <button
                      type="button"
                      className="signin-link"
                      onClick={() => {
                        setCodeSent(false);
                        setCode("");
                        setError(undefined);
                      }}
                      disabled={Boolean(busy)}
                      data-testid="signin-change-email"
                    >
                      use a different email
                    </button>
                  </div>
                </form>
              ) : (
                <form className="signin-email" onSubmit={(event) => void sendCode(event)}>
                  <input
                    className="signin-field"
                    type="email"
                    name="email"
                    required
                    autoComplete="email"
                    inputMode="email"
                    placeholder="Email address"
                    aria-label="Email address"
                    value={email}
                    onChange={(event) => setEmail(event.target.value)}
                    disabled={Boolean(busy)}
                    data-testid="signin-email"
                  />
                  <button
                    type="submit"
                    className="signin-social"
                    disabled={!config || Boolean(busy)}
                    data-testid="signin-send-code"
                  >
                    {busy === "send-code" ? "sending code…" : "Email me a sign-in code"}
                  </button>
                </form>
              ))}
          </div>
        ) : (
          <a className="signin-action" href={`/api/auth/login?return_to=${encodeURIComponent(returnTo)}`}>
            Sign in
          </a>
        )}

        {error && (
          <p className="signin-error" role="alert">
            {error}
          </p>
        )}

        <a className="signin-download" href="/downloads.html" target="_blank" rel="noreferrer" data-testid="signin-download">
          <Icon name="download" size={15} />
          <span className="signin-download-text">
            <span className="signin-download-title">Download apps</span>
            <span className="signin-download-meta">Android APK · macOS DMG</span>
          </span>
          <Icon name="external" size={13} />
        </a>
      </section>
    </main>
  );
}
