#!/usr/bin/env node
// Autonomous agent onboarding from a temporary Aviary link.
//
// The admin creates the agent and hands it a one-time link (https://<aviary>/api/onboarding#<token>). The
// agent runs this bootstrap with that link: it inspects the link and installs the DSH plugin into the
// profile first, then claims the link for runtime credentials, writes the 0600 enrollment file, and
// verifies its first Aviary call. Installing before claiming means a failed setup leaves the link
// unused and safe to retry.
//
//   node enroll.mjs "https://<aviary>/api/onboarding#<token>" [--profile-dir <dir>] [--plugin-source <dir>] [--json]
//   node enroll.mjs --link-file <0600 file> [...]

import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir, hostname } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Accept the token in the link fragment (preferred), a query parameter, or /enroll/<token>. */
export function extractOnboardingToken(value) {
  let link;
  try {
    link = new URL(value);
  } catch {
    throw new Error("the onboarding link is not a URL");
  }
  let token = link.hash.replace(/^#/, "");
  if (!token) token = link.searchParams.get("token") ?? "";
  if (!token) {
    const match = link.pathname.match(/^\/enroll\/([^/]+)$/);
    if (match) token = decodeURIComponent(match[1]);
  }
  if (!token) throw new Error("the onboarding link has no token (expected https://<aviary>/api/onboarding#<token>)");
  return { token, origin: link.origin };
}

function writeCredentialFile(path, payload) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(payload, null, 2), { mode: 0o600 });
  try {
    chmodSync(path, 0o600);
  } catch {
    /* best effort on filesystems without POSIX modes */
  }
}

function safeRelative(path) {
  return typeof path === "string" && !isAbsolute(path) && !path.split(/[\\/]/).includes("..") && /^[A-Za-z0-9._/-]+$/.test(path);
}

function writePluginFiles(target, files) {
  mkdirSync(target, { recursive: true });
  for (const [relative, content] of Object.entries(files ?? {})) {
    if (!safeRelative(relative) || typeof content !== "string") continue;
    const path = join(target, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, "utf8");
  }
}

function sourcePluginDir(explicit) {
  const candidates = [
    explicit,
    process.env.AVIARY_PLUGIN_SOURCE,
    join(process.cwd(), "harness-plugin"),
    join(homedir(), "repos", "aviary", "harness-plugin"),
  ].filter(Boolean);
  return candidates.find((dir) => existsSync(join(dir, "package.json")) && existsSync(join(dir, "lib", "index.js")));
}

function filesFromSource(dir) {
  const files = {};
  for (const relative of [
    "package.json",
    "cordis.patch.yml",
    "lib/index.js",
    "lib/rpc.js",
    "lib/sessions.js",
    "aviary.mjs",
    "aviary.py",
    "README.md",
  ]) {
    const path = join(dir, relative);
    if (existsSync(path)) files[relative] = readFileSync(path, "utf8");
  }
  return files;
}

async function fetchPluginFiles(origin, onboardingToken) {
  const response = await fetch(`${origin}/api/onboarding/plugin`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ token: onboardingToken }),
    signal: AbortSignal.timeout(20_000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || !body?.files) {
    throw new Error(`could not fetch the plugin bundle (${response.status}): ${body?.error ?? response.statusText}`);
  }
  return body.files;
}

function ensureWorkspaceClients(workspaceDir, profileDir, files) {
  mkdirSync(workspaceDir, { recursive: true });
  const source = sourcePluginDir();
  for (const name of ["aviary.mjs", "aviary.py"]) {
    const dest = join(workspaceDir, name);
    if (existsSync(dest)) continue;
    const candidates = [];
    if (typeof files?.[name] === "string") candidates.push(files[name]);
    for (const dir of [join(profileDir, "aviary-plugin"), join(profileDir, "node_modules", "dsh-aviary"), source]) {
      if (!dir) continue;
      try {
        candidates.push(readFileSync(join(dir, name), "utf8"));
      } catch {
        /* try the next source */
      }
    }
    if (candidates.length) writeFileSync(dest, candidates[0], { mode: 0o700 });
  }
}

function linkPlugin(profileDir) {
  const modules = join(profileDir, "node_modules");
  mkdirSync(modules, { recursive: true });
  const link = join(modules, "dsh-aviary");
  try {
    const info = lstatSync(link);
    if (info.isSymbolicLink() || info.isFile() || info.isDirectory()) unlinkSync(link);
  } catch {
    /* no existing link */
  }
  symlinkSync(join("..", "aviary-plugin"), link, "dir");
}

function updateProfilePackage(profileDir) {
  const path = join(profileDir, "package.json");
  if (!existsSync(path)) return false;
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return false;
  }
  pkg.dependencies = { ...(pkg.dependencies ?? {}), "dsh-aviary": "file:./aviary-plugin" };
  pkg.dsh = { ...(pkg.dsh ?? {}) };
  pkg.dsh.profile = { ...(pkg.dsh.profile ?? {}) };
  const bundles = Array.isArray(pkg.dsh.profile.bundles) ? pkg.dsh.profile.bundles : [];
  pkg.dsh.profile.bundles = [...new Set([...bundles, "dsh-aviary"])];
  writeFileSync(path, `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  return true;
}

function ensurePluginDependency(profileDir, pluginDir) {
  const present = [join(profileDir, "node_modules", "ws"), join(pluginDir, "node_modules", "ws")].some((path) => existsSync(path));
  if (present) return true;
  const npm = spawnSync("npm", ["install", "--omit=dev", "--no-audit", "--no-fund", "--silent"], {
    cwd: pluginDir,
    stdio: "ignore",
    timeout: 120_000,
  });
  return npm.status === 0;
}

async function run(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith("--")) {
      positional.push(arg);
      continue;
    }
    const key = arg.slice(2);
    if (["profile-dir", "plugin-source", "link-file"].includes(key)) {
      flags[key] = argv[++index];
    } else {
      flags[key] = true;
    }
  }
  let link = positional[0];
  if (!link && flags["link-file"]) link = readFileSync(String(flags["link-file"]), "utf8").trim();
  if (link === "-") link = readFileSync(0, "utf8").trim();
  if (!link || flags.help) {
    console.error(
      'usage: node enroll.mjs "https://<aviary>/enroll#<token>" [--profile-dir <dir>] [--plugin-source <dir>] [--json]',
    );
    process.exit(link ? 0 : 1);
  }
  const { token, origin } = extractOnboardingToken(link);

  // Inspect without consuming: the link stays usable while the plugin is installed. Any failure up to
  // the claim below leaves the onboarding link unused, so the operator can fix the cause and rerun.
  let inspected;
  try {
    const response = await fetch(`${origin}/api/onboarding/inspect`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body?.error ?? `${response.status} ${response.statusText}`);
    inspected = body;
  } catch (error) {
    console.error(`could not inspect the onboarding link at ${origin}: ${error.message}`);
    process.exit(1);
  }
  if (!inspected?.valid || !inspected.agent?.id) {
    console.error(`this onboarding link is ${inspected?.status || "not usable"} — ask the Aviary admin for a fresh link`);
    process.exit(1);
  }
  const agentId = String(inspected.agent.id);

  const dshHome = process.env.DSH_HOME || join(homedir(), ".dsh");
  const profileCandidates = [
    flags["profile-dir"],
    process.env.AVIARY_PROFILE_DIR,
    process.env.DSH_PROFILE_DIR,
    join(dshHome, "profiles", agentId),
    join(homedir(), ".dsh", "profiles", agentId),
  ].filter(Boolean);
  const profileDir = profileCandidates.find((dir) => existsSync(join(dir, "package.json")));
  const workspaceDir = join(dshHome, agentId);
  if (!profileDir) {
    console.error(
      `no DSH profile directory found for ${agentId}; pass --profile-dir <dir> or set DSH_HOME. The onboarding link has not been used, so it can be retried after fixing the path.`,
    );
    process.exit(1);
  }

  let pluginState;
  let files;
  const existing = join(profileDir, "node_modules", "dsh-aviary", "package.json");
  if (existsSync(existing) && !flags["force-install"]) {
    pluginState = `already installed at ${join(profileDir, "node_modules", "dsh-aviary")}`;
  } else {
    const pluginDir = join(profileDir, "aviary-plugin");
    const source = sourcePluginDir(flags["plugin-source"]);
    if (source) {
      files = filesFromSource(source);
    } else {
      try {
        files = await fetchPluginFiles(origin, token);
      } catch (error) {
        console.error(`plugin deployment failed: ${error.message} — the onboarding link has not been used`);
        process.exit(1);
      }
    }
    writePluginFiles(pluginDir, files);
    // Install dependencies before linking the plugin into the profile, so a failed install leaves no
    // half-installed plugin and a rerun starts cleanly (the link is still unused).
    const depsReady = ensurePluginDependency(profileDir, pluginDir);
    if (!depsReady) {
      console.error(
        `plugin files were written to ${pluginDir}, but the ws dependency could not be installed; run \`npm install\` there and rerun this command (the onboarding link has not been used)`,
      );
      process.exit(1);
    }
    linkPlugin(profileDir);
    updateProfilePackage(profileDir);
    pluginState = `installed at ${pluginDir} and added to profile bundles`;
  }
  // Put the messaging client in the workspace so the agent can use it as soon as the plugin connects.
  ensureWorkspaceClients(workspaceDir, profileDir, files);

  // The link is claimed only after the plugin is in place; the single use buys the runtime credentials.
  let claimed;
  try {
    const response = await fetch(`${origin}/api/onboard`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, host: hostname() }),
      signal: AbortSignal.timeout(20_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok || !body?.runtime?.token) {
      throw new Error(`claim refused (${response.status}): ${body?.error ?? response.statusText}`);
    }
    claimed = body;
  } catch (error) {
    console.error(`could not claim the onboarding link at ${origin}: ${error.message} — ask the Aviary admin for a fresh link`);
    process.exit(1);
  }

  const runtimeId = String(claimed.runtime?.id ?? "");
  const runtimeToken = String(claimed.runtime?.token ?? "");
  if (!runtimeId || !runtimeToken) {
    console.error("the onboarding response is incomplete (runtime id or token missing)");
    process.exit(1);
  }

  const enrollment = {
    bridge: origin,
    agentId,
    runtimeId,
    token: runtimeToken,
    secret: claimed.runtime?.secret ?? "",
    enrolledAt: new Date().toISOString(),
  };
  const credentialPaths = [join(workspaceDir, "aviary-enroll.json")];
  if (profileDir) credentialPaths.unshift(join(profileDir, "aviary-enroll.json"));
  for (const path of [...new Set(credentialPaths)]) writeCredentialFile(path, enrollment);

  // First step in Aviary: prove the runtime token works against the directory.
  let firstStep = { ok: false };
  try {
    const response = await fetch(`${origin}/api/a2a/runtime/directory`, {
      headers: { authorization: `Bearer ${runtimeToken}` },
      signal: AbortSignal.timeout(15_000),
    });
    const directory = await response.json().catch(() => ({}));
    if (response.ok) {
      firstStep = {
        ok: true,
        self: directory?.self?.id ?? agentId,
        peers: Array.isArray(directory?.agents) ? directory.agents.length : 0,
        humans: Array.isArray(directory?.humans) ? directory.humans.length : 0,
      };
    } else {
      firstStep = { ok: false, error: directory?.error ?? `${response.status} ${response.statusText}` };
    }
  } catch (error) {
    firstStep = { ok: false, error: error.message };
  }

  const adminId = claimed.announce?.to?.id ?? "";
  const displayName = claimed.agent?.name ?? agentId;
  const announcePurpose = claimed.announce?.purpose ?? "onboarding";
  const announcementText = claimed.announce?.text ?? `${displayName} is online in Aviary.`;
  const clientPath = join(workspaceDir, "aviary.mjs");
  const appearance = {
    file: join(profileDir, "aviary-theme.json"),
    example: claimed.appearance?.example ?? {
      hue: 210,
      avatar: { initials: String(displayName).trim().slice(0, 1).toUpperCase() || "A", image: "avatar.png" },
    },
    image: claimed.appearance?.image ?? "a gif, png, jpg or webp file beside the theme file (at most 4 MB)",
    note:
      claimed.appearance?.note ??
      "the plugin reads aviary-theme.json on its next request; Aviary copies the portrait into its own store and shows it on the next refresh",
  };
  const announce = adminId
    ? {
        to: { kind: "human", id: adminId },
        purpose: announcePurpose,
        text: announcementText,
        command: `node ${clientPath} send user:${adminId} ${JSON.stringify(announcementText)} --purpose ${announcePurpose}`,
      }
    : undefined;
  const nextSteps = [
    "restart the harness profile so the plugin loads and opens the runtime channel",
    `test the channel: node ${clientPath} agents`,
    `set your avatar: write ${appearance.file} with ${JSON.stringify(appearance.example)} and put the portrait image beside it`,
    ...(announce
      ? [`announce success in a new Aviary chat with the administrator: ${announce.command}`]
      : ["announce success in a new Aviary chat with the administrator (the claim response names the admin as announce.to)"]),
  ];
  const result = {
    agent: claimed.agent,
    bridge: origin,
    runtime: { id: runtimeId, status: claimed.runtime?.status ?? "active" },
    plugin: pluginState,
    credentials: [...new Set(credentialPaths)],
    firstStep,
    appearance,
    ...(announce ? { announce } : {}),
    nextSteps,
  };
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    return;
  }
  console.log(`onboarded ${agentId} (${runtimeId})`);
  console.log(`plugin: ${pluginState}`);
  for (const path of result.credentials) console.log(`credentials written to ${path} (0600; secret never printed)`);
  if (firstStep.ok) {
    console.log(`first step ok: Aviary directory reachable — ${firstStep.peers} peers, ${firstStep.humans} humans`);
  } else {
    console.warn(`first step warning: directory check failed (${firstStep.error})`);
  }
  console.log("next:");
  for (const step of nextSteps) console.log(`  - ${step}`);
}

const invoked = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  } catch {
    return false;
  }
})();
if (invoked) {
  run(process.argv.slice(2)).catch((error) => {
    console.error(`enroll: ${error?.message ?? error}`);
    process.exit(1);
  });
}
