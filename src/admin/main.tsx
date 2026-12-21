// /admin entry: a small standalone browser page. It does not load the conversation client, its
// stores, its event stream or its rail; only the admin API client and the console surface.

import { createRoot } from "react-dom/client";
import type { Me } from "../types";
import { HttpConnector } from "../lib/httpConnector";
import { hydratePreferences, readLegacyPreferences } from "../lib/prefs";
import { SignIn } from "../components/SignIn";
import { Logo } from "../ui/Logo";
import { AdminApp } from "./AdminApp";
// self-hosted fonts, same faces as the client
import "@fontsource-variable/inter/standard.css";
import "@fontsource-variable/inter/standard-italic.css";
import "@fontsource-variable/geist-mono";
import "../styles.css";
import "../tags.css";
import { Button } from "../ui/primitives";

const connector = new HttpConnector();
const root = createRoot(document.getElementById("root")!);

function Boot({ error, onRetry }: { error?: string; onRetry?: () => void }) {
  return (
    <div className="boot" role={error ? "alert" : "status"} aria-live="polite">
      <Logo subtitle="administration" />
      <p className="boot-word">{error ? "could not open administration" : "opening administration…"}</p>
      {error && <p className="boot-error">{error}</p>}
      {onRetry && (
        <Button onClick={onRetry}>try again</Button>
      )}
    </div>
  );
}

function NotAdmin() {
  return (
    <main className="signin" data-testid="admin-forbidden">
      <section className="signin-card" aria-label="administration not available">
        <Logo subtitle="administration" />
        <header className="signin-intro">
          <h1 className="signin-title">Administration is for administrators.</h1>
          <p className="signin-sub">Your account can use Aviary, but it does not have access to the admin console.</p>
        </header>
        <a className="signin-action" href="/">
          Open Aviary
        </a>
      </section>
    </main>
  );
}

async function start() {
  root.render(<Boot />);
  try {
    const me: Me = await connector.getMe();
    const preferences = { ...readLegacyPreferences(), ...me.preferences };
    hydratePreferences(me.user.id, preferences);
    if (me.user.role !== "admin") {
      root.render(<NotAdmin />);
      return;
    }
    document.title = "Aviary administration";
    root.render(<AdminApp me={{ ...me, preferences }} />);
  } catch (error) {
    if ((error as { status?: number }).status === 401) {
      root.render(<SignIn />);
      return;
    }
    root.render(<Boot error={String((error as Error | undefined)?.message ?? error)} onRetry={() => void start()} />);
  }
}

void start();
