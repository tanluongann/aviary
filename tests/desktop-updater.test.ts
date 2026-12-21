// @vitest-environment node
// The macOS shell's self-hosted updater: manifest validation, checksum-verified downloads and the
// detached install script that swaps the bundle after quit.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  appBundlePath,
  compareVersions,
  downloadVerified,
  extractUpdate,
  findAppBundle,
  installScript,
  parseUpdateManifest,
  sha256File,
  verifyAppBundle,
} from "../desktop/updater.mjs";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-updater-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const SHA = "a".repeat(64);
const MANIFEST_URL = "https://aviary.example.com/downloads/latest.json";
const manifest = (overrides: Record<string, unknown> = {}) => ({
  version: "0.3.4",
  mac: {
    zip: "Aviary-0.3.4-arm64-mac.zip",
    zipSha256: SHA,
    dmg: "Aviary-0.3.4-arm64.dmg",
    dmgSha256: "b".repeat(64),
  },
  android: { apk: "aviary-android-0.3.4.apk", sha256: "c".repeat(64), versionCode: 304 },
  ...overrides,
});

describe("compareVersions", () => {
  it("orders numeric triples and ignores a leading v", () => {
    expect(compareVersions("0.3.3", "0.3.2")).toBe(1);
    expect(compareVersions("0.3.2", "0.3.3")).toBe(-1);
    expect(compareVersions("v0.3.3", "0.3.3")).toBe(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
    expect(compareVersions("1.0.0", "0.99.99")).toBe(1);
  });

  it("falls back to 0.0.0 for nonsense", () => {
    expect(compareVersions("not-a-version", "0.0.0")).toBe(0);
    expect(compareVersions(undefined, "0.0.1")).toBe(-1);
  });
});

describe("parseUpdateManifest", () => {
  it("resolves relative artifact links against the feed and compares versions", () => {
    const parsed = parseUpdateManifest(manifest(), MANIFEST_URL, "0.3.3");
    expect(parsed).toEqual({
      version: "0.3.4",
      available: true,
      mac: {
        zip: { url: "https://aviary.example.com/downloads/Aviary-0.3.4-arm64-mac.zip", sha256: SHA },
        dmg: { url: "https://aviary.example.com/downloads/Aviary-0.3.4-arm64.dmg", sha256: "b".repeat(64) },
      },
      android: {
        apk: { url: "https://aviary.example.com/downloads/aviary-android-0.3.4.apk", sha256: "c".repeat(64) },
        versionCode: 304,
      },
    });
    expect(parseUpdateManifest(JSON.stringify(manifest()), MANIFEST_URL, "0.3.4").available).toBe(false);
    expect(parseUpdateManifest(manifest(), MANIFEST_URL, "0.4.0").available).toBe(false);
  });

  it("allows a local loopback feed for development", () => {
    const parsed = parseUpdateManifest(manifest(), "http://127.0.0.1:4173/downloads/latest.json", "0.3.0");
    expect(parsed.mac.zip.url).toBe("http://127.0.0.1:4173/downloads/Aviary-0.3.4-arm64-mac.zip");
  });

  it("refuses links off the feed origin, plain HTTP elsewhere, or bad checksums", () => {
    expect(() =>
      parseUpdateManifest(manifest({ mac: { ...manifest().mac, zip: "https://evil.example/Aviary.zip" } }), MANIFEST_URL),
    ).toThrow(/zip URL/);
    expect(() =>
      parseUpdateManifest(
        manifest({ mac: { ...manifest().mac, zip: "http://aviary.example.com/downloads/Aviary.zip" } }),
        MANIFEST_URL,
      ),
    ).toThrow(/zip URL/);
    expect(() =>
      parseUpdateManifest(manifest({ mac: { ...manifest().mac, zipSha256: "nope" } }), MANIFEST_URL),
    ).toThrow(/checksum/);
  });

  it("refuses invalid JSON, missing macOS fields and invalid versions", () => {
    expect(() => parseUpdateManifest("{", MANIFEST_URL)).toThrow(/not valid JSON/);
    expect(() => parseUpdateManifest({ version: "latest", mac: manifest().mac }, MANIFEST_URL)).toThrow(/valid version/);
    expect(() => parseUpdateManifest({ version: "0.3.4" }, MANIFEST_URL)).toThrow(/no macOS release/);
    expect(() => parseUpdateManifest(null, MANIFEST_URL)).toThrow(/no manifest/);
  });

  it("drops an invalid optional dmg or android entry instead of failing the whole feed", () => {
    const parsed = parseUpdateManifest(
      manifest({
        mac: { ...manifest().mac, dmg: "https://evil.example/a.dmg", dmgSha256: "b".repeat(64) },
        android: { apk: "https://evil.example/a.apk", sha256: "c".repeat(64) },
      }),
      MANIFEST_URL,
    );
    expect(parsed.mac.dmg).toBeUndefined();
    expect(parsed.android).toBeUndefined();
    expect(parsed.mac.zip.url).toContain("/downloads/Aviary-0.3.4-arm64-mac.zip");
  });
});

describe("sha256File and downloadVerified", () => {
  it("hashes a file with SHA-256", async () => {
    const dir = tempDir();
    const path = join(dir, "bytes.bin");
    const bytes = Buffer.from("aviary update bytes");
    writeFileSync(path, bytes);
    expect(await sha256File(path)).toBe(createHash("sha256").update(bytes).digest("hex"));
  });

  it("downloads when the checksum matches", async () => {
    const dir = tempDir();
    const bytes = Buffer.from("a valid update archive");
    const sha = createHash("sha256").update(bytes).digest("hex");
    const dest = join(dir, "nested/Aviary.zip");
    await downloadVerified({
      url: "https://aviary.example.com/downloads/Aviary.zip",
      sha256: sha,
      dest,
      fetchImpl: async () => new Response(bytes, { status: 200, headers: { "content-length": String(bytes.length) } }),
    });
    expect(readFileSync(dest)).toEqual(bytes);
  });

  it("refuses a mismatched checksum and leaves no partial file", async () => {
    const dir = tempDir();
    const dest = join(dir, "Aviary.zip");
    await expect(
      downloadVerified({
        url: "https://aviary.example.com/downloads/Aviary.zip",
        sha256: SHA,
        dest,
        fetchImpl: async () => new Response("tampered"),
      }),
    ).rejects.toThrow(/checksum/);
    expect(existsSync(dest)).toBe(false);
  });

  it("enforces the byte ceiling before and while streaming", async () => {
    const dir = tempDir();
    const dest = join(dir, "Aviary.zip");
    await expect(
      downloadVerified({
        url: "https://aviary.example.com/downloads/Aviary.zip",
        sha256: SHA,
        dest,
        maxBytes: 4,
        fetchImpl: async () => new Response("hello", { headers: { "content-length": "50" } }),
      }),
    ).rejects.toThrow(/too large/);
    await expect(
      downloadVerified({
        url: "https://aviary.example.com/downloads/Aviary.zip",
        sha256: SHA,
        dest,
        maxBytes: 4,
        fetchImpl: async () => new Response("hello"),
      }),
    ).rejects.toThrow(/too large/);
    expect(existsSync(dest)).toBe(false);
  });

  it("refuses HTTP errors and downloads redirected off the update origin", async () => {
    const dir = tempDir();
    const dest = join(dir, "Aviary.zip");
    await expect(
      downloadVerified({
        url: "https://aviary.example.com/downloads/Aviary.zip",
        sha256: SHA,
        dest,
        fetchImpl: async () => new Response("missing", { status: 404 }),
      }),
    ).rejects.toThrow(/HTTP|answered 404/);
    await expect(
      downloadVerified({
        url: "https://aviary.example.com/downloads/Aviary.zip",
        sha256: SHA,
        dest,
        fetchImpl: async () =>
          ({
            ok: true,
            status: 200,
            url: "https://evil.example/Aviary.zip",
            headers: new Headers(),
            body: "bytes",
            arrayBuffer: async () => new TextEncoder().encode("bytes").buffer,
          }) as unknown as Response,
      }),
    ).rejects.toThrow(/left the update origin/);
  });
});

describe("bundle discovery and verification", () => {
  it("finds exactly one app bundle in an unpacked archive", async () => {
    const dir = tempDir();
    expect(await findAppBundle(dir)).toBeUndefined();
    mkdirSync(join(dir, "Aviary.app"));
    expect(await findAppBundle(dir)).toBe(join(dir, "Aviary.app"));
    mkdirSync(join(dir, "Other.app"));
    expect(await findAppBundle(dir)).toBeUndefined();
  });

  it("refuses a path that is not a macOS app bundle", async () => {
    const dir = tempDir();
    await expect(verifyAppBundle(join(dir, "Nope.app"), "0.3.4")).rejects.toThrow(/not a macOS app bundle/);
  });

  it("derives the bundle path from the running executable", () => {
    expect(appBundlePath("/Applications/Aviary.app/Contents/MacOS/Aviary")).toBe("/Applications/Aviary.app");
  });

  it.skipIf(process.platform !== "darwin")("unpacks a zip with ditto and verifies a signed bundle", async () => {
    const dir = tempDir();
    const source = join(dir, "source", "Aviary.app");
    mkdirSync(join(source, "Contents", "MacOS"), { recursive: true });
    writeFileSync(
      join(source, "Contents", "Info.plist"),
      `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>net.aviary.desktop</string>
<key>CFBundleShortVersionString</key><string>0.3.4</string>
<key>CFBundleExecutable</key><string>aviary-test</string>
</dict></plist>`,
    );
    // A real executable is not needed for codesign to sign a flat bundle, so an empty file works
    // for this test of the plist/version/signature checks.
    const executable = join(source, "Contents", "MacOS", "aviary-test");
    writeFileSync(executable, "");
    chmodSync(executable, 0o755);
    execFileSync("codesign", ["--force", "--deep", "--sign", "-", source]);

    const zip = join(dir, "Aviary.zip");
    execFileSync("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", source, zip]);
    const extractDir = join(dir, "extracted");
    await extractUpdate(zip, extractDir);
    const staged = await findAppBundle(extractDir);
    expect(staged).toBe(join(extractDir, "Aviary.app"));
    await expect(verifyAppBundle(staged!, "0.3.4")).resolves.toBe(true);
    await expect(verifyAppBundle(staged!, "0.3.5")).rejects.toThrow(/expected/);
  });
});

describe("install script", () => {
  it("waits for the app to quit and swaps the staged bundle with the previous one removed", () => {
    const dir = tempDir();
    const app = join(dir, "Aviary.app");
    const staged = join(dir, "staged", "Aviary.app");
    mkdirSync(app, { recursive: true });
    mkdirSync(staged, { recursive: true });
    writeFileSync(join(app, "which"), "old");
    writeFileSync(join(staged, "which"), "new");
    const script = join(dir, "install.sh");
    const log = join(dir, "install.log");
    writeFileSync(script, installScript());
    chmodSync(script, 0o700);
    execFileSync("/bin/sh", [script, "99999999", app, staged, "0", log]);
    expect(readFileSync(join(app, "which"), "utf8")).toBe("new");
    expect(existsSync(staged)).toBe(false);
    expect(existsSync(`${app}.previous-1`)).toBe(false);
    expect(readFileSync(log, "utf8")).toContain("updated");
  });

  it("only relaunches when asked", () => {
    const script = installScript();
    expect(script).toContain('if [ "$relaunch" = "1" ]');
    expect(script).toContain('open "$app"');
  });
});
