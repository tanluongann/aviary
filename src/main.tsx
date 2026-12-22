import { createRoot } from "react-dom/client";
import { App } from "./App";
import { HttpConnector } from "./lib/httpConnector";
import { DEFAULT_ME } from "./lib/identity";
import { hydratePreferences, readLegacyPreferences } from "./lib/prefs";
import { hydrateReads } from "./lib/reads";
import { cleanAcks, hydrateAcks, sameAcks } from "./lib/acks";
import { cleanMarks, sameMarks } from "./lib/unread";
import { SignIn } from "./components/SignIn";
import { DeviceApproval } from "./components/DeviceApproval";
import { legacyAdminPath } from "./lib/route";
import type { Me } from "./types";
import { Logo } from "./ui/Logo";
import { Button } from "./ui/primitives";
// Self-hosted so the same face is drawn on every machine: Inter (the public fallback for OpenAI Sans,
// which is what modern Codex-style harnesses render with) and Geist Mono for commands and identifiers.
import "@fontsource-variable/inter/standard.css";
// the real italic cut, so an emphasised word in a transcript is not a synthesised slant
import "@fontsource-variable/inter/standard-italic.css";
import "@fontsource-variable/geist-mono";
import "./styles.css";
// a feature sheet of its own: agent tags (the main sheet stays the design system)
import "./tags.css";

// The installed Android/iOS shell: cache the door, never the API. The desktop window owns its own
// fallback and does not register a worker; local http development leaves this off as well.
if (location.protocol === "https:" && !("aviaryDesktop" in window) && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" }).catch(() => undefined);
  });
}

// The live connector only. The product has no fixture mode: sample data lives under tests/fixtures and
// is loaded by the tests, never by the app.
const connector = new HttpConnector();
const root = createRoot(document.getElementById("root")!);

/** The bridge's assumed user, merged once with this browser's pre-user choices. */
async function loadMe(): Promise<Me> {
  if (!connector.getMe) return DEFAULT_ME;
  const me = await connector.getMe();
  const legacy = readLegacyPreferences();
  const preferences = { ...legacy, ...me.preferences };
  // the cache must be ready before App's hooks take their initial read; the old unscoped keys are
  // folded into the payload here and removed by hydrate, so there is one source from now on
  hydratePreferences(me.user.id, preferences);
  // how far this person has read each chat: the bridge's copy folded into this browser's cache. Marks
  // made here that the bridge has not seen (a window that closed offline) go up once, so the other
  // windows learn them.
  const reads = hydrateReads(me.user.id, me.reads);
  if (connector.saveReads && !sameMarks(reads, cleanMarks(me.reads))) void connector.saveReads(reads).catch(() => undefined);
  const acks = hydrateAcks(me.user.id, me.acks);
  if (connector.saveAcks && !sameAcks(acks, cleanAcks(me.acks))) void connector.saveAcks(acks).catch(() => undefined);
  // a one-time (and then idempotent) write of the merged copy: the bridge holds the durable prefs
  void connector.savePreferences?.(preferences).catch(() => undefined);
  return { ...me, preferences, reads, acks };
}

function Boot({ error, onRetry }: { error?: string; onRetry?: () => void }) {
  return (
    <div className="boot" role={error ? "alert" : "status"} aria-live="polite">
      <Logo />
      <p className="boot-word">{error ? "could not open Aviary" : "opening…"}</p>
      {error && <p className="boot-error">{error}</p>}
      {onRetry && (
        <Button onClick={onRetry}>try again</Button>
      )}
    </div>
  );
}

async function start() {
  root.render(<Boot />);
  try {
    const me = await loadMe();
    // The visible conversation paints from cache; the rail's other chats warm a couple seconds later.
    root.render(<App connector={connector} me={me} now={new Date()} timing={{ warmMs: 2500 }} />);
  } catch (error) {
    // 401 is not a broken bridge: it is the door. The provider owns the form, not this page.
    if ((error as { status?: number }).status === 401) {
      root.render(<SignIn />);
      return;
    }
    root.render(<Boot error={String((error as Error | undefined)?.message ?? error)} onRetry={() => void start()} />);
  }
}

// A native app's Custom Tab lands on `/?device=<code>`: the approval page owns the window before
// the authenticated app boots, so a signed-out person gets the ordinary door and returns here.
const deviceCode = new URLSearchParams(window.location.search).get("device")?.trim();
if (deviceCode) root.render(<DeviceApproval code={deviceCode} />);
else {
  // Old in-client console links move to the standalone browser console.
  const adminTarget = legacyAdminPath(window.location.search);
  if (adminTarget) window.location.replace(adminTarget);
  else void start();
}
