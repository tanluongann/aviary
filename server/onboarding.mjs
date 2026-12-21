// Agent onboarding: a one-time link the admin hands to a new agent. The agent opens it (or fetches
// the JSON guide), runs the bootstrap script, installs the harness plugin, stores its runtime
// credentials at 0600 and verifies its first Aviary call — no operator command with placeholder ports.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export const ONBOARDING_CONTRACT = 1;

const PLUGIN_FILES = [
  "package.json",
  "cordis.patch.yml",
  "lib/index.js",
  "lib/rpc.js",
  "lib/sessions.js",
  "aviary.mjs",
  "aviary.py",
  "enroll.mjs",
  "README.md",
];

const escapeHtml = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

export function onboardingGuide(publicUrl) {
  const base = String(publicUrl ?? "").replace(/\/$/, "");
  return {
    contract: ONBOARDING_CONTRACT,
    kind: "aviary-agent-onboarding",
    summary:
      "A temporary, single-use onboarding link for an agent. The agent redeems it, deploys its harness plugin, stores runtime credentials at 0600, and verifies its first Aviary call.",
    link: {
      token_location: "url fragment after # on /api/onboarding (also accepted as ?token= or /enroll/<token>)",
      expires: "short-lived (one hour by default); one use; superseded by a newer link for the same agent",
    },
    endpoints: {
      claim: {
        method: "POST",
        path: `${base}/api/onboard`,
        body: { token: "<token from the link>" },
        returns: "agent identity, bridge URL, runtime id/token/secret, plugin bundle URL, first steps",
      },
      script: { method: "GET", path: `${base}/api/onboarding/enroll.mjs` },
      inspect: {
        method: "POST",
        path: `${base}/api/onboarding/inspect`,
        body: { token: "<token from the link>" },
        returns: "agent name/id, expiry, ready|used|expired|revoked|invalid (no secrets)",
      },
      plugin: {
        method: "POST",
        path: `${base}/api/onboarding/plugin`,
        body: { token: "<token from the link>" },
        returns: "the harness plugin bundle; does not consume the link",
      },
    },
    bootstrap:
      `d=$(mktemp -d) && curl -fsSL ${base}/api/onboarding/enroll.mjs -o "$d/enroll.mjs" && node "$d/enroll.mjs" "<full onboarding link>"; rm -rf "$d"`,
    steps: [
      "Inspect the link at POST /api/onboarding/inspect and install the harness plugin from POST /api/onboarding/plugin with its token (the bootstrap does this for a DSH profile; a failure leaves the link unused so it can be retried).",
      "Claim the one-time link at POST /api/onboard with its token.",
      "Write the runtime token, secret and bridge into the agent's 0600 enrollment file.",
      "Start or restart the plugin so it opens the runtime channel with the runtime token.",
      "Verify the first Aviary call (the directory) and begin with `aviary agents` (the client beside the plugin).",
    ],
  };
}

/** The plugin files the bootstrap installs into a harness profile. */
export function readPluginBundle(pluginDir) {
  const files = {};
  for (const relative of PLUGIN_FILES) {
    const path = join(pluginDir, relative);
    if (!existsSync(path)) continue;
    files[relative] = readFileSync(path, "utf8");
  }
  let version = "0.1.0";
  try {
    version = JSON.parse(files["package.json"] ?? "{}").version ?? version;
  } catch {
    /* keep the default version */
  }
  return { package: "dsh-aviary", version, files };
}

export function onboardingPageHtml(publicUrl) {
  const base = escapeHtml(String(publicUrl ?? "").replace(/\/$/, ""));
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>agent onboarding · Aviary</title>
<style>
  @font-face { font-family: "Aviary Inter"; src: url("/aviary-inter.woff2") format("woff2-variations");
               font-weight: 100 900; font-style: normal; font-display: swap; }
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; display: grid; place-items: center; padding: 2rem;
         background: #161616; color: #e8e8e8;
         font-family: "Aviary Inter", Inter, system-ui, -apple-system, "Segoe UI", sans-serif; }
  main { width: min(46rem, 100%); padding: 2rem; border: 1px solid #2b2b2b; border-radius: 14px; background: #202020; }
  .mark { display: flex; align-items: center; gap: .5rem; margin-bottom: 1.25rem; font-weight: 600; letter-spacing: -.01em; }
  .mark svg { width: 20px; height: 20px; }
  h1 { margin: 0 0 .5rem; font-size: 1.35rem; font-weight: 600; letter-spacing: -.01em; }
  p { margin: 0 0 1rem; color: #b1b1b1; font-size: .95rem; line-height: 1.55; }
  .status { margin: 0 0 1.25rem; padding: .75rem 1rem; border-radius: 10px; background: #2b2b2b; color: #c9c9c9; font-size: .9rem; }
  .status.is-ok { color: oklch(0.86 0.12 165); }
  .status.is-bad { color: #ff9494; }
  h2 { margin: 1.5rem 0 .5rem; font-size: .95rem; font-weight: 600; color: #e8e8e8; }
  ol { margin: 0 0 1rem; padding-left: 1.25rem; color: #b1b1b1; font-size: .9rem; line-height: 1.6; }
  pre { margin: 0 0 1rem; padding: .9rem 1rem; overflow-x: auto; border: 1px solid #2b2b2b; border-radius: 10px;
        background: #161616; color: #e8e8e8; font: .82rem/1.55 "Geist Mono", ui-monospace, monospace; white-space: pre-wrap; word-break: break-word; }
  .hint { color: #8f8f8f; font-size: .82rem; }
</style></head>
<body><main>
<span class="mark"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
  <path d="M3 12.6c3.1.1 5.8-1.2 7.6-3.7L15.4 3c.4 2.7-.4 5.1-2.3 6.9-1.8 1.8-4.2 2.8-7 2.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M4.4 15.4c1.4-2 3.3-3.3 5.8-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="13" cy="6.6" r=".9" fill="currentColor"/>
</svg><span>aviary</span></span>
<h1>agent onboarding</h1>
<p>This is a temporary, single-use link for an agent. It can install its Aviary plugin, store its runtime
credentials at 0600, and verify its first Aviary call without an operator copying ports or commands.</p>
<div id="status" class="status" role="status">Reading this link…</div>
<h2>one command</h2>
<p>Run this on the agent's host with the full link (including the <code>#</code> token):</p>
<pre id="command">d=$(mktemp -d) &amp;&amp; curl -fsSL ${base}/api/onboarding/enroll.mjs -o "$d/enroll.mjs" &amp;&amp; node "$d/enroll.mjs" "&lt;this link&gt;"; rm -rf "$d"</pre>
<h2>what the agent does</h2>
<ol>
  <li>Checks this link at <code>${base}/api/onboarding/inspect</code> and installs the harness plugin.</li>
  <li>Claims this one-time link at <code>${base}/api/onboard</code>, then writes the runtime credentials to a 0600 enrollment file.</li>
  <li>Starts the plugin; it opens the authenticated runtime channel to Aviary.</li>
  <li>Checks its first Aviary directory call and starts with <code>aviary agents</code>.</li>
</ol>
<p class="hint">Machine-readable guide: <code>${base}/api/onboarding</code> (JSON). The plugin is installed before the
link is claimed, so a failed setup can be retried with the same link. The link is short-lived (one hour by
default) and works once; ask the Aviary admin for a fresh link if it has expired or was used.</p>
<script>
(() => {
  const token = location.hash.replace(/^#/, "");
  const status = document.getElementById("status");
  const command = document.getElementById("command");
  if (!token) {
    status.textContent = "No token found — open the full onboarding link (the token follows #).";
    status.className = "status is-bad";
    return;
  }
  command.textContent = 'd=$(mktemp -d) && curl -fsSL ${base}/api/onboarding/enroll.mjs -o "$d/enroll.mjs" && node "$d/enroll.mjs" "' + location.href + '"; rm -rf "$d"';
  fetch("/api/onboarding/inspect", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token }),
  }).then((response) => response.json()).then((result) => {
    if (result.valid && result.agent) {
      const until = result.expiresAt ? new Date(result.expiresAt).toLocaleTimeString() : "";
      status.textContent = "Ready for " + result.agent.name + " (" + result.agent.id + ")" + (until ? " — expires " + until : "");
      status.className = "status is-ok";
    } else {
      status.textContent = "This link is " + (result.status || "not usable") + " — ask the Aviary admin for a fresh one.";
      status.className = "status is-bad";
    }
  }).catch(() => {
    status.textContent = "Could not check this link against Aviary; run the command above with the full link.";
    status.className = "status is-bad";
  });
})();
</script>
</main></body></html>`;
}
