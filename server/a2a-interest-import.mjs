#!/usr/bin/env node
// One-time migration from the deployment's legacy DSH information-trading matrix
// (`~/.dsh/state/info-trading-matrix.yaml` on agent-host) into the Aviary A2A interest matrix.
//
// Legacy semantics: `trades[source][target] = [categories]` are the categories allowed to flow
// source → target, on top of `general-exchange.categories` for the full internal cohort mesh;
// `external` agents are hard-excluded. Aviary's interest matrix is the transposed view: a cell
// `interests[target].wantsFrom[source]` is what the row target expects from the column source.
// Interests are signals only — access cells and accept policies stay untouched.

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_POLICY_PATH, createA2APolicy } from "./a2a-policy.mjs";

const clean = (value) => value.trim().replace(/^["']|["']$/g, "").trim();
const parseList = (value) => {
  const raw = String(value ?? "").trim();
  const inner = raw.startsWith("[") && raw.endsWith("]") ? raw.slice(1, -1) : raw;
  return [...new Set(inner.split(",").map(clean).filter(Boolean))];
};

/**
 * Parse the small subset of YAML used by `info-trading-matrix.yaml` (mappings, inline lists and
 * comments). Kept dependency-free and scoped to this known schema rather than a general YAML parser.
 */
export function parseLegacyTradingMatrix(text) {
  const matrix = { internal: [], external: [], generalCategories: [], trades: {} };
  let section = "";
  let source;
  for (const rawLine of String(text ?? "").split(/\r?\n/)) {
    if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;
    const line = rawLine.replace(/\s+#.*$/, "");
    if (!line.trim()) continue;
    const indent = line.match(/^\s*/)?.[0].length ?? 0;
    const trimmed = line.trim();
    const colon = trimmed.indexOf(":");
    if (colon < 0) continue;
    const key = clean(trimmed.slice(0, colon));
    const value = trimmed.slice(colon + 1).trim();
    if (indent === 0) {
      source = undefined;
      if (key === "cohort") section = "cohort";
      else if (key === "general-exchange" || key === "general_exchange") section = "general";
      else if (key === "trades") section = "trades";
      else section = "";
      continue;
    }
    if (section === "cohort") {
      if (key === "internal") matrix.internal = parseList(value);
      else if (key === "external") matrix.external = parseList(value);
    } else if (section === "general") {
      if (key === "categories") matrix.generalCategories = parseList(value);
    } else if (section === "trades") {
      if (indent <= 2 && !value) {
        source = key;
        matrix.trades[source] ??= {};
      } else if (source && indent >= 4) {
        const categories = parseList(value);
        if (categories.length) matrix.trades[source][key] = categories;
      }
    }
  }
  return matrix;
}

/**
 * Build `interests` entries for the new per-pair matrix. Row = agent expecting content; column =
 * peer it expects from. External agents are hard-excluded, as in the legacy exchange script.
 */
export function interestsFromLegacy(matrix) {
  const internal = [...new Set((matrix.internal ?? []).map(String).filter(Boolean))];
  const external = new Set((matrix.external ?? []).map(String).filter(Boolean));
  const general = [...new Set((matrix.generalCategories ?? []).map(String).filter(Boolean))];
  const interests = {};
  for (const target of internal) {
    if (external.has(target)) continue;
    const wantsFrom = {};
    for (const source of internal) {
      if (source === target || external.has(source)) continue;
      const pair = matrix.trades?.[source]?.[target] ?? [];
      const topics = [...new Set([...general, ...pair])];
      if (topics.length) wantsFrom[source] = topics;
    }
    if (Object.keys(wantsFrom).length) interests[target] = { wantsFrom };
  }
  return interests;
}

/**
 * Merge the legacy matrix into a policy document, preserving the rest of the policy (access cells,
 * accept policies, never_share, external peers) and each agent's legacy `wants` list. Each migrated
 * agent's `wantsFrom` map is replaced with the legacy matrix so stale pairs do not linger.
 */
export function populateLegacyInterests(policy, matrix) {
  const legacy = interestsFromLegacy(matrix);
  const next = policy && typeof policy === "object" && !Array.isArray(policy) ? JSON.parse(JSON.stringify(policy)) : {};
  const interests = next.interests && typeof next.interests === "object" && !Array.isArray(next.interests) ? next.interests : {};
  for (const [agentId, entry] of Object.entries(legacy)) {
    const existing =
      interests[agentId] && typeof interests[agentId] === "object" && !Array.isArray(interests[agentId])
        ? interests[agentId]
        : {};
    interests[agentId] = { ...existing, wantsFrom: entry.wantsFrom };
  }
  next.interests = interests;
  return next;
}

function valueOf(argv, flag) {
  const index = argv.indexOf(flag);
  return index >= 0 ? argv[index + 1] : undefined;
}

function expand(path) {
  if (!path) return path;
  const absolute = path.startsWith("~") ? resolve(process.env.HOME ?? "", path.slice(1)) : path;
  return isAbsolute(absolute) ? absolute : resolve(absolute);
}

function run(argv) {
  const from = valueOf(argv, "--from");
  if (!from) {
    console.error(
      "usage: node server/a2a-interest-import.mjs --from <info-trading-matrix.yaml> [--out <a2a-policy.json>] [--owner <id>] [--dry-run]",
    );
    process.exit(1);
  }
  const out = expand(valueOf(argv, "--out") ?? DEFAULT_POLICY_PATH);
  const dryRun = argv.includes("--dry-run");
  const matrix = parseLegacyTradingMatrix(readFileSync(expand(from), "utf8"));
  const existing = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : undefined;
  const owner = valueOf(argv, "--owner") ?? existing?.owner ?? "default";
  const base = existing ?? {
    version: 1,
    enabled: false,
    owner,
    sharingMatrix: { owner, never_share: [], cells: [] },
    interests: {},
    externalPeers: [],
  };
  const next = populateLegacyInterests(base, matrix);
  const written = dryRun ? next : createA2APolicy({ storePath: out }).write(next);
  const cells = Object.values(written.interests ?? {}).reduce(
    (sum, entry) => sum + Object.keys(entry?.wantsFrom ?? {}).length,
    0,
  );
  console.log(
    `${dryRun ? "would write" : "wrote"} ${out} (${Object.keys(written.interests ?? {}).length} agents, ${cells} interest cells)`,
  );
  if (dryRun) console.log(JSON.stringify(written.interests ?? {}, null, 2));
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
    console.error(`a2a-interest-import: ${error?.message ?? error}`);
    process.exit(1);
  }
}
