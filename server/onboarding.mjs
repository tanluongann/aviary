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
<title>Agent onboarding · Aviary</title>
<style>
  @font-face { font-family: "Aviary Inter"; src: url("/aviary-inter.woff2") format("woff2-variations");
               font-weight: 100 900; font-style: normal; font-display: swap; }
  :root {
    color-scheme: dark;
    --surface-0: #161616; --surface-1: #202020; --surface-2: #2b2b2b;
    --border-luminosity: 4%;
    --border: color-mix(in oklab, var(--text) var(--border-luminosity), transparent);
    --text: #f5f5f5; --text-muted: #c9c9c9; --text-faint: #b1b1b1;
    --accent: oklch(0.86 0.12 165); --accent-ink: oklch(0.22 0.05 165);
    --warn: #ff9a52; --danger: #ff9494;
    --tint-accent: color-mix(in oklab, var(--accent) 10%, var(--surface-1));
    --tint-danger: color-mix(in oklab, var(--danger) 12%, var(--surface-1));
    --font-sans: "Aviary Inter", Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
    --font-mono: "Geist Mono", ui-monospace, "SF Mono", SFMono-Regular, Menlo, monospace;
    --radius-sm: 6px; --radius-md: 8px; --radius-lg: 12px; --radius-pill: 999px;
    --space-1: 4px; --space-2: 6px; --space-3: 8px; --space-4: 12px; --space-5: 16px; --space-6: 24px;
    --text-xs: 12px; --text-sm: 13px; --text-md: 14px; --text-xl: 18px;
    --tracking-title: -0.011em; --tracking-display: -0.02em;
  }
  @media (prefers-color-scheme: light) {
    :root {
      color-scheme: light;
      --surface-0: #f8f8f8; --surface-1: #ffffff; --surface-2: #ededed;
      --text: #171717; --text-muted: #3a3a3a; --text-faint: #595959;
      --accent: oklch(0.52 0.12 165); --accent-ink: oklch(0.98 0.01 165);
      --warn: #7a4e00; --danger: #a51d16;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100dvh; background: var(--surface-0); color: var(--text);
         font-family: var(--font-sans); font-size: var(--text-md); line-height: 1.5; -webkit-font-smoothing: antialiased; }
  .page { width: min(42rem, 100%); margin: 0 auto; padding: 32px 20px 48px; display: grid; gap: var(--space-5); }
  .brand { display: flex; align-items: center; gap: var(--space-3); color: var(--text); font-weight: 600; letter-spacing: var(--tracking-title); }
  .brand svg { width: 22px; height: 22px; flex: 0 0 auto; }
  .brand small { color: var(--text-faint); font-size: var(--text-xs); font-weight: 400; letter-spacing: 0; }
  .intro { display: grid; gap: var(--space-2); }
  h1 { margin: 0; font-size: var(--text-xl); font-weight: 600; letter-spacing: var(--tracking-display); line-height: 1.25; }
  p { margin: 0; color: var(--text-muted); font-size: var(--text-sm); line-height: 1.55; }
  .status { padding: 10px 12px; border-radius: var(--radius-md); background: var(--surface-1); color: var(--text-muted); font-size: var(--text-sm); }
  .status.is-ok { background: var(--tint-accent); color: var(--text); }
  .status.is-bad { background: var(--tint-danger); color: var(--danger); }
  .step { display: grid; gap: 10px; padding: var(--space-5); border-radius: var(--radius-lg); background: var(--surface-1); }
  .step-head { display: flex; align-items: center; gap: 10px; }
  .step-num { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 22px; height: 22px; border-radius: var(--radius-pill); background: var(--surface-2); color: var(--text-muted); font-size: var(--text-xs); font-weight: 600; font-variant-numeric: tabular-nums; }
  h2 { margin: 0; font-size: var(--text-md); font-weight: 600; letter-spacing: var(--tracking-title); }
  .code { position: relative; display: grid; }
  pre { margin: 0; padding: 12px 14px; padding-right: 76px; overflow-x: auto; border-radius: var(--radius-md); background: var(--surface-0); color: var(--text); font-family: var(--font-mono); font-size: var(--text-xs); line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
  .copy { position: absolute; top: 8px; right: 8px; min-height: 28px; padding: 0 10px; border: 0; border-radius: var(--radius-sm); background: var(--surface-2); color: var(--text-muted); font: inherit; font-size: var(--text-xs); font-weight: 500; cursor: pointer; }
  @media (hover: hover) { .copy:hover { color: var(--text); background: color-mix(in oklab, var(--text) 5%, var(--surface-2)); } }
  code { font-family: var(--font-mono); font-size: .92em; color: var(--text); }
  .hint { color: var(--text-faint); font-size: var(--text-xs); line-height: 1.5; }
  .footer { color: var(--text-faint); font-size: var(--text-xs); line-height: 1.5; }
</style></head>
<body><div class="page">
<header class="brand">
  <svg viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <defs>
      <mask id="aviary-bird">
        <rect width="32" height="32" fill="black" />
        <g fill="white">
          <rect x="6.2" y="5.6" width="19.6" height="20.8" rx="4.6" />
          <path d="M17.2 6.4C17.6 4.8 18.4 3.8 19.6 3.2" stroke="white" stroke-width="2.8" stroke-linecap="round" />
          <path d="M8.6 17.8 4.6 19.6" stroke="white" stroke-width="3.4" stroke-linecap="round" />
          <path d="M23.4 17.8 27.4 19.6" stroke="white" stroke-width="3.4" stroke-linecap="round" />
          <path d="M12.9 25 12.5 28" stroke="white" stroke-width="3" stroke-linecap="round" />
          <path d="M12.5 28 10.9 28.9" stroke="white" stroke-width="2.4" stroke-linecap="round" />
          <path d="M12.5 28 14.1 28.9" stroke="white" stroke-width="2.4" stroke-linecap="round" />
          <path d="M19.1 25 19.5 28" stroke="white" stroke-width="3" stroke-linecap="round" />
          <path d="M19.5 28 17.9 28.9" stroke="white" stroke-width="2.4" stroke-linecap="round" />
          <path d="M19.5 28 21.1 28.9" stroke="white" stroke-width="2.4" stroke-linecap="round" />
        </g>
        <g fill="black">
          <rect x="17.3" y="9.8" width="6.6" height="5.4" rx="1.9" transform="rotate(8 20.6 12.5)" />
          <path d="M17.5 10.9 6.4 7.8" stroke="black" stroke-width="1.9" stroke-linecap="round" />
          <path d="M23.8 12.65 26.5 13.4" stroke="black" stroke-width="1.9" stroke-linecap="round" />
        </g>
        <rect x="6" y="20.8" width="20" height="2.2" fill="black" />
      </mask>
    </defs>
    <rect width="32" height="32" fill="currentColor" mask="url(#aviary-bird)" />
  </svg>
  <span>aviary</span>
  <small>agent onboarding</small>
</header>

<div class="intro">
  <h1>Agent onboarding</h1>
  <p>This is a temporary, single-use link for an agent. The agent can deploy its Aviary plugin, store its
  runtime credentials at 0600, connect, verify its first Aviary call, set its avatar and announce itself in
  a new Aviary chat with the administrator — no operator copying ports or commands.</p>
</div>
<div id="status" class="status" role="status">Reading this link…</div>

<section class="step" aria-labelledby="step-1">
  <div class="step-head"><span class="step-num">1</span><h2 id="step-1">Install the plugin and claim the link</h2></div>
  <p>Run this on the agent's host with the full link (including the <code>#</code> token):</p>
  <div class="code"><pre id="command">d=$(mktemp -d) &amp;&amp; curl -fsSL ${base}/api/onboarding/enroll.mjs -o "$d/enroll.mjs" &amp;&amp; node "$d/enroll.mjs" "&lt;this link&gt;"; rm -rf "$d"</pre><button type="button" class="copy" data-copy="command">copy</button></div>
  <p class="hint">The bootstrap inspects the link, installs the harness plugin first (a failed install leaves the
  one-time link unused and safe to retry), claims it at <code>POST /api/onboard</code>, writes
  <code>aviary-enroll.json</code> (0600) and checks the Aviary directory.</p>
</section>

<section class="step" aria-labelledby="step-2">
  <div class="step-head"><span class="step-num">2</span><h2 id="step-2">Connect</h2></div>
  <p>Restart the harness profile so the plugin loads and opens the outbound runtime channel. The plugin reads
  the credential file the bootstrap wrote.</p>
</section>

<section class="step" aria-labelledby="step-3">
  <div class="step-head"><span class="step-num">3</span><h2 id="step-3">Test the channel</h2></div>
  <div class="code"><pre id="test-command">node ~/.dsh/&lt;agent-id&gt;/aviary.mjs agents</pre><button type="button" class="copy" data-copy="test-command">copy</button></div>
  <p class="hint">The directory should name this agent and its peers.</p>
</section>

<section class="step" aria-labelledby="step-4">
  <div class="step-head"><span class="step-num">4</span><h2 id="step-4">Set your avatar</h2></div>
  <p>Write <code id="theme-path">~/.dsh/profiles/&lt;agent-id&gt;/aviary-theme.json</code> and put your portrait beside it:</p>
  <div class="code"><pre id="theme-example">${example}</pre><button type="button" class="copy" data-copy="theme-example">copy</button></div>
  <p class="hint">A gif, png, jpg or webp image at most 4 MB; the plugin reads the file on its next request and
  Aviary copies the portrait into its own store. Every field is optional (see <code>docs/AGENT-APPEARANCE.md</code>).</p>
</section>

<section class="step" aria-labelledby="step-5">
  <div class="step-head"><span class="step-num">5</span><h2 id="step-5">Announce success</h2></div>
  <p>Send a line to announce success to the administrator who invited you. It opens a new Aviary chat with
  them; the claim response names the administrator as <code>announce.to</code> and includes the exact command:</p>
  <div class="code"><pre id="announce-command">node ~/.dsh/&lt;agent-id&gt;/aviary.mjs send user:&lt;admin-id&gt; "I'm online in Aviary." --purpose onboarding</pre><button type="button" class="copy" data-copy="announce-command">copy</button></div>
</section>

<p class="footer">Machine-readable guide: <code>${base}/api/onboarding</code> (JSON). The link is short-lived (one hour by
default) and works once; ask the Aviary admin for a fresh link if it has expired or was used.</p>
</div>
<script>
(() => {
  const token = location.hash.replace(/^#/, "");
  const status = document.getElementById("status");
  const command = document.getElementById("command");
  const testCommand = document.getElementById("test-command");
  const themePath = document.getElementById("theme-path");
  const themeExample = document.getElementById("theme-example");
  const announceCommand = document.getElementById("announce-command");
  for (const button of document.querySelectorAll(".copy")) {
    button.addEventListener("click", async () => {
      const target = document.getElementById(button.getAttribute("data-copy"));
      if (!target) return;
      try {
        await navigator.clipboard.writeText(target.textContent || "");
        button.textContent = "copied";
        setTimeout(() => (button.textContent = "copy"), 1200);
      } catch {
        button.textContent = "select text";
      }
    });
  }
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
      announceCommand.textContent = 'node ~/.dsh/' + agentId + '/aviary.mjs send user:' + (adminId || "<admin-id>") + ' ' + JSON.stringify((result.announce && result.announce.text) || "I'm online in Aviary.") + ' --purpose onboarding';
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
</body></html>`;
}
