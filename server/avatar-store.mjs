// Aviary keeps its own copy of every agent portrait. The window only ever fetches from the bridge, so
// the agent's host never has to be reachable from wherever the window is opened: the source is read
// once (when it appears or changes), the bytes are stored here, and later requests are served from
// disk. If the source becomes unreachable the last copy stays on screen rather than breaking the avatar.
//
// The store is `<AVIARY_AVATARS or <repo>/data/avatars>/<agent>/avatar.<ext>` plus `meta.json`, which
// records the source's name and its size/mtime fingerprint so a re-read happens only on a real change.

import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { imageType } from "./theme.mjs";

export const AVATAR_ROOT = process.env.AVIARY_AVATARS ?? fileURLToPath(new URL("../data/avatars/", import.meta.url));

const dirOf = (agentId) => join(AVATAR_ROOT, agentId);
const fileOf = (name) => `avatar.${name.split(".").pop().toLowerCase()}`;

/** The stored portrait, or nothing: `{ bytes, type, name, stamp }` as it was ingested. */
export function storedAvatar(agentId) {
  try {
    const dir = dirOf(agentId);
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    if (typeof meta?.name !== "string") return undefined;
    const bytes = readFileSync(join(dir, fileOf(meta.name)));
    const type = imageType(meta.name);
    return type && bytes.length > 0 ? { bytes, type, name: meta.name, stamp: meta.stamp } : undefined;
  } catch {
    return undefined;
  }
}

/** Replace the stored portrait for an agent; only ever one image is kept per agent. */
export function storeAvatar(agentId, name, bytes, stamp) {
  const dir = dirOf(agentId);
  mkdirSync(dir, { recursive: true });
  const keep = fileOf(name);
  for (const entry of readdirSync(dir)) {
    if (entry !== keep && entry !== "meta.json") rmSync(join(dir, entry), { force: true });
  }
  const target = join(dir, keep);
  const tmp = join(dir, `.tmp-${process.pid}-${Date.now()}`);
  writeFileSync(tmp, bytes);
  renameSync(tmp, target);
  writeFileSync(join(dir, "meta.json"), JSON.stringify({ name, stamp }));
}
