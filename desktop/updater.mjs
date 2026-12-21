// The macOS shell's small, self-hosted updater. A release publishes `latest.json` beside its
// artifacts under `<origin>/downloads/`; this module validates the manifest and archive, verifies the
// SHA-256 and the app's bundle identity/signature, and prepares a detached swap script that runs after
// the app quits. No update server: the tenant's own origin is the feed.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createReadStream } from "node:fs";

const execFileAsync = promisify(execFile);
const MAX_UPDATE_BYTES = 512 * 1024 * 1024; // an Aviary zip is ~120 MB; refuse anything absurd
const SHA256 = /^[0-9a-f]{64}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** Compare dotted release versions; returns 1, 0 or -1 (stable SemVer numeric triple). */
export function compareVersions(a, b) {
  const parts = (value) => {
    const match = /^v?(\d+)\.(\d+)\.(\d+)/i.exec(String(value ?? "").trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : [0, 0, 0];
  };
  const left = parts(a);
  const right = parts(b);
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index] ? 1 : -1;
  }
  return 0;
}

function assetUrl(value, base) {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const manifest = new URL(base);
    const url = new URL(value.trim(), manifest);
    // The feed and its archives must live on the same origin: a manifest cannot point the updater at
    // an arbitrary third-party host. HTTPS is required (loopback HTTP is allowed for local tests).
    if (url.origin !== manifest.origin) return undefined;
    const loopback = ["localhost", "127.0.0.1", "[::1]", "::1"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return undefined;
    return url.toString();
  } catch {
    return undefined;
  }
}

/**
 * Validate a `latest.json` and resolve its relative archive links against its own URL.
 * Returns `{ available, version, mac: { zip: { url, sha256 }, dmg? }, android? }`.
 */
export function parseUpdateManifest(raw, manifestUrl, currentVersion = "0.0.0") {
  let value = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error("the update feed is not valid JSON");
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("the update feed has no manifest");
  const version = typeof value.version === "string" ? value.version.trim().replace(/^v/i, "") : "";
  if (!VERSION.test(version)) throw new Error("the update feed has no valid version");
  const mac = value.mac;
  if (!mac || typeof mac !== "object" || Array.isArray(mac)) throw new Error("the update feed has no macOS release");
  const zipUrl = assetUrl(mac.zip, manifestUrl);
  if (!zipUrl) throw new Error("the update feed has no valid macOS zip URL");
  const zipSha = typeof mac.zipSha256 === "string" && SHA256.test(mac.zipSha256) ? mac.zipSha256.toLowerCase() : undefined;
  if (!zipSha) throw new Error("the update feed has no valid macOS zip checksum");
  let dmg;
  if (typeof mac.dmg === "string" && typeof mac.dmgSha256 === "string" && SHA256.test(mac.dmgSha256)) {
    const url = assetUrl(mac.dmg, manifestUrl);
    if (url) dmg = { url, sha256: mac.dmgSha256.toLowerCase() };
  }
  let android;
  const apkUrl = value.android ? assetUrl(value.android.apk, manifestUrl) : undefined;
  if (apkUrl && typeof value.android.sha256 === "string" && SHA256.test(value.android.sha256)) {
    android = {
      apk: { url: apkUrl, sha256: value.android.sha256.toLowerCase() },
      ...(Number.isFinite(value.android.versionCode) ? { versionCode: Number(value.android.versionCode) } : {}),
    };
  }
  return {
    version,
    available: compareVersions(version, currentVersion) > 0,
    ...(dmg ? { mac: { zip: { url: zipUrl, sha256: zipSha }, dmg } } : { mac: { zip: { url: zipUrl, sha256: zipSha } } }),
    ...(android ? { android } : {}),
  };
}

/** SHA-256 of a file, streamed so a large archive is never held twice. */
export async function sha256File(path) {
  const hash = createHash("sha256");
  await new Promise((resolveStream, reject) => {
    const stream = createReadStream(path);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", resolveStream);
  });
  return hash.digest("hex");
}

/** Fetch an archive, enforce a byte ceiling and verify its SHA-256 before it is kept. */
export async function downloadVerified({
  url,
  sha256,
  dest,
  fetchImpl = fetch,
  maxBytes = MAX_UPDATE_BYTES,
}) {
  await mkdir(dirname(dest), { recursive: true, mode: 0o700 });
  const response = await fetchImpl(url, { signal: AbortSignal.timeout(10 * 60_000), cache: "no-store" });
  if (!response || !response.ok) throw new Error(`the update download answered ${response?.status ?? "nothing"}`);
  if (response.url) {
    let finalOrigin;
    try {
      finalOrigin = new URL(response.url).origin;
    } catch {
      finalOrigin = undefined;
    }
    if (finalOrigin && finalOrigin !== new URL(url).origin) {
      throw new Error("the update download left the update origin");
    }
  }
  const declared = Number(response.headers?.get?.("content-length") ?? 0);
  if (Number.isFinite(declared) && declared > maxBytes) throw new Error("the update is too large");
  await rm(dest, { force: true });
  try {
    if (response.body) {
      const body = Readable.fromWeb(response.body);
      let total = 0;
      const counter = async function* (source) {
        for await (const chunk of source) {
          total += chunk.length;
          if (total > maxBytes) throw new Error("the update is too large");
          yield chunk;
        }
      };
      await pipeline(counter(body), createWriteStream(dest, { mode: 0o600 }));
    } else {
      const bytes = Buffer.from(await response.arrayBuffer());
      if (bytes.length > maxBytes) throw new Error("the update is too large");
      await writeFile(dest, bytes, { mode: 0o600 });
    }
    if ((await sha256File(dest)) !== String(sha256).toLowerCase()) {
      throw new Error("the update did not match its checksum");
    }
  } catch (error) {
    await rm(dest, { force: true });
    throw error;
  }
  return dest;
}

/** A zip archive must unpack with macOS's own ditto, into a fresh directory. */
export async function extractUpdate(zipPath, destDir) {
  await rm(destDir, { recursive: true, force: true });
  await mkdir(destDir, { recursive: true, mode: 0o700 });
  await execFileAsync("ditto", ["-x", "-k", zipPath, destDir]);
}

/** The Aviary.app inside an unpacked update directory, if there is exactly one app bundle. */
export async function findAppBundle(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const apps = entries.filter((entry) => entry.isDirectory() && entry.name.endsWith(".app")).map((entry) => entry.name);
  if (apps.length !== 1) return undefined;
  return join(dir, apps[0]);
}

/** Check the bundle is the app this updater belongs to and that its signature still verifies. */
export async function verifyAppBundle(appPath, expectedVersion) {
  const plist = join(appPath, "Contents", "Info.plist");
  let id;
  let version;
  try {
    id = (await execFileAsync("plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist])).stdout.trim();
    version = (await execFileAsync("plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist])).stdout.trim();
  } catch {
    throw new Error("the update is not a macOS app bundle");
  }
  if (id !== "net.aviary.desktop") throw new Error("the update is not Aviary");
  if (compareVersions(version, expectedVersion) !== 0) throw new Error(`the update bundle is version ${version}, expected ${expectedVersion}`);
  try {
    await execFileAsync("codesign", ["--verify", "--deep", "--strict", appPath]);
  } catch {
    throw new Error("the update app bundle has an invalid code signature");
  }
  return true;
}

/** The app bundle containing the running executable (Contents/MacOS/Aviary → Aviary.app). */
export function appBundlePath(execPath) {
  return resolve(dirname(dirname(dirname(execPath))));
}

/**
 * The detached shell script that runs after Aviary quits: wait for the pid to leave, swap the bundle
 * with a rollback copy, clear quarantine, and optionally relaunch. All paths arrive as arguments.
 */
export function installScript() {
  return `#!/bin/sh
set -u
pid="$1"
app="$2"
staged="$3"
relaunch="$4"
log="$5"
exec >>"$log" 2>&1
echo "[$(date)] installing update; waiting for $pid"
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i+1))
  if [ "$i" -ge 150 ]; then
    echo "timed out waiting for the app to quit"
    exit 1
  fi
  sleep 0.2
done
backup="\${app}.previous-$$"
if mv "$app" "$backup" 2>/dev/null; then
  if mv "$staged" "$app" 2>/dev/null; then
    xattr -dr com.apple.quarantine "$app" 2>/dev/null || true
    rm -rf "$backup"
    echo "[$(date)] updated $app"
    if [ "$relaunch" = "1" ]; then
      open "$app" 2>/dev/null || true
    fi
  else
    echo "could not place the new app; restoring the previous one"
    mv "$backup" "$app" 2>/dev/null || true
    exit 1
  fi
else
  echo "could not move the previous app"
  exit 1
fi
`;
}
