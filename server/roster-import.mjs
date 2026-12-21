#!/usr/bin/env node
// One-time roster migration from the existing DSH / aerie agent metadata.
//
// It reads only public-safe directory facts: a DSH agent's `- **Role:**` line, its skill directory
// names (minus the fleet-wide boilerplate and persona/intimacy skills), and aerie's `description` +
// `skills_allowlist` from `agent.yaml`. It never copies AGENTS.md's persona, private memory or
// intimate rules into the roster. Curated introductions/expertise belong in `--overrides` (JSON
// keyed by agent id) or in the admin console after import.
//
//   node server/roster-import.mjs --from ~/.dsh [--aerie-agents /etc/aerie/agents] \
//        [--overrides roster-overrides.json] [--out data/roster.json] [--dry-run]

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_ROSTER_PATH, normalizeProfile } from "./roster-store.mjs";

const BOILERPLATE_SKILLS = new Set([
  "a2a-agent-messaging",
  "advisor-gate",
  "agent-1password-vault",
  "agent-task-tracker",
  "anydoc-convert",
  "aviary-content",
  "aviary-session-tags",
  "aviary-tags",
  "content-template",
  "dreaming",
  "email-himalaya",
  "feishu-send-file",
  "goal-system",
  "html-ppt",
  "laya-decisions",
  "panic-board",
  "qmd-priority",
  "self-improving-agent",
  "skill-creator",
]);
const PRIVATE_SKILL = /^(personality[-_]|the-bond|emotional-|intimacy|intimate|codebook|private[-_])/i;

export function parseAgentsMarkdown(text) {
  const lines = String(text ?? "").split("\n");
  let role = "";
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s*-\s*\*\*Role:\*\*\s*(.*)$/i.exec(lines[index]);
    if (!match) continue;
    const parts = [match[1].trim()];
    for (let next = index + 1; next < lines.length && parts.join(" ").length < 120; next += 1) {
      if (/^\s*[-#]/.test(lines[next]) || !lines[next].trim()) break;
      parts.push(lines[next].trim());
    }
    role = parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 120);
    break;
  }
  return { role };
}

export function parseAerieAgentYaml(text) {
  const lines = String(text ?? "").split("\n");
  let description = "";
  const skills = [];
  let inSkills = false;
  for (const line of lines) {
    const desc = /^description:\s*(.*)$/.exec(line);
    if (desc && desc[1].trim()) {
      description = desc[1].trim().replace(/^["']|["']$/g, "").slice(0, 2000);
      inSkills = false;
      continue;
    }
    if (/^skills_allowlist:\s*$/.test(line)) {
      inSkills = true;
      continue;
    }
    if (inSkills) {
      const item = /^\s*-\s*([A-Za-z0-9._-]+)\s*$/.exec(line);
      if (item) {
        skills.push(item[1]);
        continue;
      }
      if (/^\S/.test(line) && !line.startsWith("#")) inSkills = false;
    }
  }
  return { description, skills };
}

function directoryNames(path) {
  try {
    return readdirSync(path, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .filter((name) => !name.startsWith(".") && /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(name))
      .sort();
  } catch {
    return [];
  }
}

function cleanSkillList(names) {
  return names.filter((name) => !BOILERPLATE_SKILLS.has(name) && !PRIVATE_SKILL.test(name)).slice(0, 40);
}

/** Collect profiles from DSH workspaces and optional aerie agent directories. */
export function collectRoster({ dshRoot, aerieRoot, overrides = {} } = {}) {
  const agents = {};
  if (dshRoot && existsSync(dshRoot)) {
    const skip = new Set(["sessions", "scripts", "shared", "storages", "backups", "profiles", "skills-repo", "installation", "node_modules"]);
    for (const entry of readdirSync(dshRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".") || skip.has(entry.name) || entry.name.startsWith("installation")) continue;
      if (entry.name === "crew") continue;
      const id = entry.name;
      const dir = join(dshRoot, id);
      const agentsFile = join(dir, "AGENTS.md");
      const skillsDir = join(dir, "skills");
      if (!existsSync(agentsFile) && !existsSync(skillsDir)) continue;
      let parsed = { role: "" };
      try {
        parsed = parseAgentsMarkdown(readFileSync(agentsFile, "utf8"));
      } catch {
        /* a workspace without AGENTS.md still contributes its skill names */
      }
      agents[id] = {
        role: parsed.role,
        introduction: "",
        skills: cleanSkillList(directoryNames(skillsDir)),
        expertise: [],
      };
    }
  }
  if (aerieRoot && existsSync(aerieRoot)) {
    for (const entry of readdirSync(aerieRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const id = entry.name;
      const yamlPath = join(aerieRoot, id, "agent.yaml");
      if (!existsSync(yamlPath)) continue;
      let parsed = { description: "", skills: [] };
      try {
        parsed = parseAerieAgentYaml(readFileSync(yamlPath, "utf8"));
      } catch {
        continue;
      }
      agents[id] = {
        role: parsed.description.split(/[—.]| - /)[0].trim().slice(0, 120),
        introduction: parsed.description,
        skills: parsed.skills,
        expertise: [],
      };
    }
  }
  for (const [id, override] of Object.entries(overrides ?? {})) {
    if (!override || typeof override !== "object") continue;
    const base = agents[id] ?? { role: "", introduction: "", skills: [], expertise: [] };
    agents[id] = {
      ...base,
      ...(override.role !== undefined ? { role: override.role } : {}),
      ...(override.introduction !== undefined ? { introduction: override.introduction } : {}),
      ...(override.skills !== undefined ? { skills: override.skills } : {}),
      ...(override.expertise !== undefined ? { expertise: override.expertise } : {}),
    };
  }
  const normalized = {};
  for (const [id, profile] of Object.entries(agents)) {
    normalized[id] = normalizeProfile(profile, id);
  }
  return { version: 1, agents: normalized };
}

function valueOf(argv, flag) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
}

function run(argv) {
  const dshRoot = valueOf(argv, "--from");
  const aerieRoot = valueOf(argv, "--aerie-agents");
  const overridesPath = valueOf(argv, "--overrides");
  const out = valueOf(argv, "--out") ?? DEFAULT_ROSTER_PATH;
  const dryRun = argv.includes("--dry-run");
  if (!dshRoot && !aerieRoot && !overridesPath) {
    console.error("usage: node server/roster-import.mjs --from <dsh-home> [--aerie-agents <dir>] [--overrides <json>] [--out <file>] [--dry-run]");
    process.exit(1);
  }
  const expand = (path) => (path ? (isAbsolute(path) ? path : resolve(path.startsWith("~") ? join(process.env.HOME ?? "", path.slice(1)) : path)) : undefined);
  let overrides = {};
  if (overridesPath) {
    overrides = JSON.parse(readFileSync(expand(overridesPath), "utf8"));
    if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new Error("--overrides must be a JSON object keyed by agent id");
  }
  const roster = collectRoster({ dshRoot: expand(dshRoot), aerieRoot: expand(aerieRoot), overrides });
  const target = isAbsolute(out) ? out : resolve(out.startsWith("~") ? join(process.env.HOME ?? "", out.slice(1)) : out);
  if (!dryRun) {
    mkdirSync(dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(roster, null, 2), { mode: 0o600 });
    renameSync(tmp, target);
  }
  for (const [id, profile] of Object.entries(roster.agents)) {
    console.log(`${id}: ${profile.role || "(no role)"} · ${profile.skills.length} skills`);
  }
  console.log(`${dryRun ? "would write" : "wrote"} ${target} (${Object.keys(roster.agents).length} agents)`);
}

const invoked = (() => {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
  } catch {
    return false;
  }
})();
if (invoked) {
  try {
    run(process.argv.slice(2));
  } catch (error) {
    console.error(`roster-import: ${error?.message ?? error}`);
    process.exit(1);
  }
}
