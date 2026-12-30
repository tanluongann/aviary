// The DSH plugin's production adapter-only loopback door (no debug port): it answers the discovery
// URL's watchdog probes (/health, /describe) on the same ephemeral port the A2A CLI uses, while the
// harness session routes stay hidden from loopback.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { apply } from "../harness-plugin/lib/index.js";

describe("the DSH adapter-only door", () => {
  it("answers /health and /describe, and keeps harness routes off loopback", async () => {
    const root = mkdtempSync(join(tmpdir(), "dsh-door-"));
    mkdirSync(join(root, "fennel"), { recursive: true });
    mkdirSync(join(root, "profiles", "fennel"), { recursive: true });
    const effects: Array<() => void> = [];
    const ctx = {
      logger: { info() {}, warn() {}, error() {} },
      profileContext: { name: "fennel", dir: join(root, "profiles", "fennel"), home: root },
      get: () => undefined,
      effect(fn: () => unknown) {
        const release = fn();
        if (typeof release === "function") effects.push(release as () => void);
        return release;
      },
      on: () => () => {},
    };
    apply(ctx, { host: "127.0.0.1" });
    try {
      const discovery = join(root, "fennel", ".aviary.json");
      let url = "";
      for (let i = 0; i < 60 && !url; i += 1) {
        if (existsSync(discovery)) {
          try {
            url = JSON.parse(readFileSync(discovery, "utf8")).url;
          } catch {
            /* written a moment ago */
          }
        }
        if (!url) await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(url).toBeTruthy();
      const health = await fetch(`${url}/health`);
      expect(health.status).toBe(200);
      expect((await health.json()).agent).toBe("fennel");
      expect((await fetch(`${url}/describe`)).status).toBe(200);
      expect((await fetch(`${url}/sessions`)).status).toBe(404);
    } finally {
      for (const release of effects) release();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
