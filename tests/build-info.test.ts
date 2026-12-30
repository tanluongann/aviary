// @vitest-environment node
// Which build the origin runs: deploy configuration records the ref, and the health surfaces report it
// without making a probe guess. A malformed or missing value is omitted, never invented.

import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { buildInfo } from "../server/build-info.mjs";

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer();
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as import("node:net").AddressInfo;
      probe.close(() => resolve(port));
    });
  });

describe("buildInfo", () => {
  it("reads the ref and build time from the environment", () => {
    expect(
      buildInfo({
        env: { AVIARY_BUILD_REF: "a206ba6", AVIARY_BUILT_AT: "2026-12-31T01:02:03Z" },
        file: "/nonexistent/build.json",
      }),
    ).toEqual({ ref: "a206ba6", builtAt: "2026-12-31T01:02:03.000Z" });
  });

  it("falls back to build.json and lets the environment win", () => {
    const root = mkdtempSync(join(tmpdir(), "aviary-build-"));
    try {
      const file = join(root, "build.json");
      writeFileSync(file, JSON.stringify({ ref: "v0.4.0", builtAt: "2026-12-30T00:00:00Z", version: "0.4.0" }));
      expect(buildInfo({ env: {}, file })).toEqual({ ref: "v0.4.0", builtAt: "2026-12-30T00:00:00.000Z", version: "0.4.0" });
      expect(buildInfo({ env: { AVIARY_BUILD_REF: "deadbee" }, file })).toMatchObject({ ref: "deadbee" });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("omits junk instead of reporting it", () => {
    expect(buildInfo({ env: { AVIARY_BUILD_REF: "bad ref\n", AVIARY_BUILT_AT: "yesterday" }, file: "/none" })).toEqual({});
    expect(buildInfo({ env: {}, file: "/none" })).toEqual({});
  });
});

describe("the health surfaces", () => {
  const root = mkdtempSync(join(tmpdir(), "aviary-build-bridge-"));
  let child: ReturnType<typeof spawn> | undefined;
  afterAll(() => {
    child?.kill("SIGTERM");
    rmSync(root, { recursive: true, force: true });
  });

  it("reports the deployed ref on /healthz and /health", async () => {
    const fleetPath = join(root, "fleet.json");
    writeFileSync(fleetPath, JSON.stringify({ dsh: [], other: [] }));
    const port = await freePort();
    const base = `http://127.0.0.1:${port}`;
    child = spawn(process.execPath, [join(process.cwd(), "server/app.mjs"), String(port)], {
      cwd: root,
      env: {
        ...process.env,
        NODE_ENV: "test",
        AVIARY_FLEET: fleetPath,
        AVIARY_AUTH: "off",
        AVIARY_BOOTSTRAP_ADMIN_ID: "avery",
        AVIARY_BOOTSTRAP_ADMIN_NAME: "Avery",
        AVIARY_HOST: "127.0.0.1",
        AVIARY_PUBLIC_URL: base,
        AVIARY_BUILD_REF: "a206ba6",
        AVIARY_BUILT_AT: "2026-12-31T00:00:00Z",
        AVIARY_ROSTER: join(root, "roster.json"),
        AVIARY_CONTROL_PLANE: join(root, "control-plane.json"),
        AVIARY_AUDIT: join(root, "audit.jsonl"),
        AVIARY_EVENTS_DB: join(root, "events.db"),
        AVIARY_A2A_DB: join(root, "a2a.db"),
        AVIARY_A2A_POLICY: join(root, "a2a-policy.json"),
        AVIARY_RUNTIME_TOKENS: join(root, "tokens.json"),
        AVIARY_OBJECTS_DB: join(root, "objects.db"),
        AVIARY_OBJECTS_DIR: join(root, "objects"),
        AVIARY_PREFS: join(root, "preferences.json"),
        AVIARY_NOTES: join(root, "notes.json"),
        AVIARY_AVATARS: join(root, "avatars"),
        AVIARY_PUSH_FILE: join(root, "push.json"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    for (let i = 0; i < 80; i += 1) {
      try {
        if ((await fetch(`${base}/healthz`)).ok) break;
      } catch {
        /* not listening yet */
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const live = await (await fetch(`${base}/healthz`)).json();
    expect(live).toMatchObject({ ok: true, ref: "a206ba6", builtAt: "2026-12-31T00:00:00.000Z" });
    // Readiness (503 here: the sample fleet is empty) carries the same ref.
    const readiness = await fetch(`${base}/health`);
    const body = await readiness.json();
    expect(body).toMatchObject({ ok: false, ref: "a206ba6", builtAt: "2026-12-31T00:00:00.000Z" });
  });
});
