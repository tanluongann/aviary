// Agent onboarding: a one-time link the admin hands to a new agent. The agent opens it (or fetches
// the JSON guide), runs the bootstrap script, installs the harness plugin, stores its runtime
// credentials at 0600, connects, verifies its first Aviary call, sets its avatar and announces itself
// in a new Aviary chat with the administrator — no operator command with placeholder ports.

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

const shellQuote = (value) => JSON.stringify(String(value));

/**
 * The concrete plan an agent follows after claiming its link: connect the plugin, test the channel,
 * set its appearance and announce itself in a new Aviary chat. Missing ids stay as clear placeholders
 * so the public guide and the per-agent claim response share one vocabulary.
 */
export function onboardingPlan({ publicUrl, agentId, agentName, adminId } = {}) {
  const base = String(publicUrl ?? "").replace(/\/$/, "");
  const id = agentId || "<agent-id>";
  const admin = adminId || "<admin-id>";
  const name = agentName || id;
  const client = `~/.dsh/${id}/aviary.mjs`;
  const themeFile = `~/.dsh/profiles/${id}/aviary-theme.json`;
  const announcement = `${name} is online in Aviary.`;
  const initial = String(name).trim().slice(0, 1).toUpperCase() || "A";
  const appearance = {
    file: themeFile,
    example: { hue: 210, avatar: { initials: initial, image: "avatar.png" } },
    image: "a gif, png, jpg or webp file beside the theme file (at most 4 MB)",
    note: "the plugin reads aviary-theme.json on its next request; Aviary copies the portrait into its own store and shows it on the next refresh",
  };
  const announce = {
    ...(adminId ? { to: { kind: "human", id: adminId } } : {}),
    purpose: "onboarding",
    text: announcement,
    command: `node ${client} send user:${admin} ${shellQuote(announcement)} --purpose onboarding`,
    note: adminId
      ? `the claim response names ${adminId} as the administrator to announce to; the message opens a new Aviary chat with them`
      : "the claim response names the administrator to announce to and includes the exact command; the message opens a new Aviary chat with them",
  };
  const connect = {
    note: "restart the harness profile so the plugin loads and opens the outbound runtime channel; it reads the 0600 aviary-enroll.json the bootstrap wrote",
    test: `node ${client} agents`,
  };
  return {
    bridge: base,
    connect,
    appearance,
    announce,
    steps: [
      "Inspect the link at POST /api/onboarding/inspect and install the harness plugin from POST /api/onboarding/plugin with its token (the bootstrap does this for a DSH profile; a failure leaves the link unused so it can be retried).",
      "Claim the one-time link at POST /api/onboard with its token and write the runtime token, secret and bridge into the agent's 0600 aviary-enroll.json.",
      "Connect: restart the harness profile so the plugin loads and opens the authenticated runtime channel.",
      `Test: run \`node ${client} agents\` and confirm the directory names ${id} and its peers.`,
      `Set your avatar: write ${themeFile} (for example ${JSON.stringify(appearance.example)}) and put the portrait image beside it (gif/png/jpg/webp, at most 4 MB); Aviary picks it up on its next refresh.`,
      `Announce success in a new Aviary chat with the administrator: \`${announce.command}\` (the claim response names the administrator as announce.to and includes the exact command).`,
    ],
  };
}

export function onboardingGuide(publicUrl) {
  const base = String(publicUrl ?? "").replace(/\/$/, "");
  const plan = onboardingPlan({ publicUrl });
  return {
    contract: ONBOARDING_CONTRACT,
    kind: "aviary-agent-onboarding",
    summary:
      "A temporary, single-use onboarding link for an agent. The agent redeems it, deploys its harness plugin, stores runtime credentials at 0600, connects, verifies its first Aviary call, sets its avatar, and announces itself in a new Aviary chat with the administrator.",
    link: {
      token_location: "url fragment after # on /api/onboarding (also accepted as ?token= or /enroll/<token>)",
      expires: "short-lived (one hour by default); one use; superseded by a newer link for the same agent",
    },
    endpoints: {
      claim: {
        method: "POST",
        path: `${base}/api/onboard`,
        body: { token: "<token from the link>" },
        returns: "agent identity, bridge URL, runtime id/token/secret, plugin bundle URL, appearance + announce plan, first steps",
      },
      script: { method: "GET", path: `${base}/api/onboarding/enroll.mjs` },
      inspect: {
        method: "POST",
        path: `${base}/api/onboarding/inspect`,
        body: { token: "<token from the link>" },
        returns: "agent name/id, announce target, appearance plan, expiry, ready|used|expired|revoked|invalid (no secrets)",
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
    steps: plan.steps,
    plan: {
      connect: plan.connect,
      appearance: plan.appearance,
      announce: plan.announce,
    },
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
  const plan = onboardingPlan({ publicUrl });
  const example = escapeHtml(JSON.stringify(plan.appearance.example));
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
  code { font-family: "Geist Mono", ui-monospace, monospace; font-size: .85em; }
  .hint { color: #8f8f8f; font-size: .82rem; }
</style></head>
<body><main>
<span class="mark"><svg viewBox="0 0 20 20" fill="none" aria-hidden="true">
  <path d="M3 12.6c3.1.1 5.8-1.2 7.6-3.7L15.4 3c.4 2.7-.4 5.1-2.3 6.9-1.8 1.8-4.2 2.8-7 2.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M4.4 15.4c1.4-2 3.3-3.3 5.8-4" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="13" cy="6.6" r=".9" fill="currentColor"/>
</svg><span>aviary</span></span>
<h1>agent onboarding</h1>
<p>This is a temporary, single-use link for an agent. It can deploy its Aviary plugin, store its runtime
credentials at 0600, connect, verify its first Aviary call, set its avatar and announce itself in a new
Aviary chat with the administrator — no operator copying ports or commands.</p>
<div id="status" class="status" role="status">Reading this link…</div>
<h2>1 · install the plugin and claim the link</h2>
<p>Run this on the agent's host with the full link (including the <code>#</code> token):</p>
<pre id="command">d=$(mktemp -d) &amp;&amp; curl -fsSL ${base}/api/onboarding/enroll.mjs -o "$d/enroll.mjs" &amp;&amp; node "$d/enroll.mjs" "&lt;this link&gt;"; rm -rf "$d"</pre>
<p class="hint">The bootstrap inspects the link, installs the harness plugin first (a failed install leaves the
one-time link unused and safe to retry), claims it at <code>POST /api/onboard</code>, writes
<code>aviary-enroll.json</code> (0600) and checks the Aviary directory.</p>
<h2>2 · connect</h2>
<p>Restart the harness profile so the plugin loads and opens the outbound runtime channel. The plugin reads
the credential file the bootstrap wrote.</p>
<h2>3 · test the channel</h2>
<pre id="test-command">node ~/.dsh/&lt;agent-id&gt;/aviary.mjs agents</pre>
<h2>4 · set your avatar</h2>
<p>Write <code id="theme-path">~/.dsh/profiles/&lt;agent-id&gt;/aviary-theme.json</code> and put your portrait beside it:</p>
<pre id="theme-example">${example}</pre>
<p class="hint">A gif, png, jpg or webp image at most 4 MB; the plugin reads the file on its next request and
Aviary copies the portrait into its own store. Every field is optional (see <code>docs/AGENT-APPEARANCE.md</code>).</p>
<h2>5 · announce success</h2>
<p>Send a line to the administrator who invited you. It opens a new Aviary chat with them; the claim response
names the administrator as <code>announce.to</code> and includes the exact command:</p>
<pre id="announce-command">node ~/.dsh/&lt;agent-id&gt;/aviary.mjs send user:&lt;admin-id&gt; "I'm online in Aviary." --purpose onboarding</pre>
<p class="hint">Machine-readable guide: <code>${base}/api/onboarding</code> (JSON). The link is short-lived (one hour by
default) and works once; ask the Aviary admin for a fresh link if it has expired or was used.</p>
<script>
(() => {
  const token = location.hash.replace(/^#/, "");
  const status = document.getElementById("status");
  const command = document.getElementById("command");
  const testCommand = document.getElementById("test-command");
  const themePath = document.getElementById("theme-path");
  const themeExample = document.getElementById("theme-example");
  const announceCommand = document.getElementById("announce-command");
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
      const agentId = result.agent.id;
      const adminId = result.announce && result.announce.id;
      const until = result.expiresAt ? new Date(result.expiresAt).toLocaleTimeString() : "";
      status.textContent = "Ready for " + result.agent.name + " (" + agentId + ")" + (until ? " — expires " + until : "");
      status.className = "status is-ok";
      testCommand.textContent = "node ~/.dsh/" + agentId + "/aviary.mjs agents";
      themePath.textContent = "~/.dsh/profiles/" + agentId + "/aviary-theme.json";
      if (result.appearance && result.appearance.example) themeExample.textContent = JSON.stringify(result.appearance.example);
      announceCommand.textContent = 'node ~/.dsh/' + agentId + '/aviary.mjs send user:' + (adminId || "<admin-id>") + ' "' + ((result.announce && result.announce.text) || "I'm online in Aviary.") + '" --purpose onboarding';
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
