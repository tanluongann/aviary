import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { onboardingGuide, onboardingPageHtml, onboardingPlan, readPluginBundle } from "../server/onboarding.mjs";
import { extractOnboardingToken } from "../harness-plugin/enroll.mjs";

describe("agent onboarding link", () => {
  it("documents the claim / script / inspect / plugin endpoints and bootstrap", () => {
    const guide = onboardingGuide("https://aviary.example/");
    expect(guide).toMatchObject({
      contract: 1,
      kind: "aviary-agent-onboarding",
      endpoints: {
        claim: { method: "POST", path: "https://aviary.example/api/onboard" },
        script: { method: "GET", path: "https://aviary.example/api/onboarding/enroll.mjs" },
        inspect: { method: "POST", path: "https://aviary.example/api/onboarding/inspect" },
        plugin: { method: "POST", path: "https://aviary.example/api/onboarding/plugin" },
      },
    });
    expect(String((guide as any).bootstrap)).toContain("enroll.mjs");
    expect(String((guide as any).bootstrap)).toContain("mktemp");
    // The plugin is installed before the one-time link is claimed, so a failed setup can be retried.
    expect((guide as any).steps[0]).toMatch(/install/i);
    expect((guide as any).steps[1]).toMatch(/claim/i);
    // The whole run is documented: connect, test, appearance and the announcement in a new chat.
    const steps = JSON.stringify((guide as any).steps);
    expect(steps).toMatch(/connect/i);
    expect(steps).toContain("aviary.mjs agents");
    expect(steps).toContain("aviary-theme.json");
    expect(steps).toContain("--purpose onboarding");
    expect(steps).toContain("user:<admin-id>");
    expect((guide as any).plan.appearance.file).toContain(".dsh/profiles/<agent-id>/aviary-theme.json");
    expect((guide as any).plan.announce.command).toContain("user:<admin-id>");
    expect(JSON.stringify(guide)).not.toMatch(/\ba2a agents\b/);
  });

  it("builds a concrete per-agent plan from the claim identities", () => {
    const plan = onboardingPlan({
      publicUrl: "https://aviary.example/",
      agentId: "scout",
      agentName: "Scout",
      adminId: "avery",
    });
    expect(plan.bridge).toBe("https://aviary.example");
    expect(plan.appearance.file).toBe("~/.dsh/profiles/scout/aviary-theme.json");
    expect(plan.appearance.example).toEqual({
      hue: 210,
      avatar: { initials: "S", image: "avatar.png" },
    });
    expect(plan.connect.test).toBe("node ~/.dsh/scout/aviary.mjs agents");
    expect(plan.announce).toMatchObject({
      to: { kind: "human", id: "avery" },
      purpose: "onboarding",
      text: "Scout is online in Aviary.",
      command: 'node ~/.dsh/scout/aviary.mjs send user:avery "Scout is online in Aviary." --purpose onboarding',
    });
    expect(plan.steps.join("\n")).not.toContain("<agent-id>");
    expect(plan.steps.join("\n")).not.toContain("<admin-id>");

    // Without ids the public guide uses placeholders so it can be served before a link exists.
    const generic = onboardingPlan({ publicUrl: "https://aviary.example" });
    expect(generic.appearance.file).toContain("<agent-id>");
    expect(generic.announce.command).toContain("user:<admin-id>");
    expect(generic.announce.to).toBeUndefined();
  });

  it("serves an onboarding page that reads the link token from the fragment", () => {
    const html = onboardingPageHtml("https://aviary.example");
    expect(html).toContain("agent onboarding");
    expect(html).toContain("location.hash");
    expect(html).toContain("/api/onboarding/inspect");
    expect(html).toContain("mktemp");
    expect(html).toContain("aviary-theme.json");
    expect(html).toContain("aviary.mjs agents");
    expect(html).toContain("--purpose onboarding");
    expect(html).toContain("announce success");
    // the page follows the client's design system and supports light/dark
    expect(html).toContain("prefers-color-scheme: light");
    expect(html).toContain("aviary-bird");
    expect(html).toContain('data-copy="command"');
    expect(html).toContain('data-copy="announce-command"');
  });

  it("extracts the token from a fragment, query or /enroll/<token> link", () => {
    expect(extractOnboardingToken("https://aviary.example/api/onboarding#secret-token")).toEqual({
      token: "secret-token",
      origin: "https://aviary.example",
    });
    expect(extractOnboardingToken("https://aviary.example/enroll#legacy-token").token).toBe("legacy-token");
    expect(extractOnboardingToken("https://aviary.example/api/onboarding?token=q-token").token).toBe("q-token");
    expect(extractOnboardingToken("https://aviary.example/enroll/path-token").token).toBe("path-token");
    expect(() => extractOnboardingToken("https://aviary.example/api/onboarding")).toThrow(/no token/);
    expect(() => extractOnboardingToken("not a link")).toThrow(/not a URL/);
  });

  it("bundles the plugin files needed to deploy a DSH runtime", () => {
    const dir = mkdtempSync(join(tmpdir(), "aviary-plugin-"));
    mkdirSync(join(dir, "lib"), { recursive: true });
    writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "dsh-aviary", version: "1.2.3" }));
    writeFileSync(join(dir, "lib/index.js"), "export function apply() {}\n");
    writeFileSync(join(dir, "lib/rpc.js"), "export const rpc = {};\n");
    // The messaging client travels with the plugin under its own name.
    writeFileSync(join(dir, "aviary.py"), "#!/usr/bin/env python3\n");
    writeFileSync(join(dir, "aviary.mjs"), "#!/usr/bin/env node\n");
    const bundle = readPluginBundle(dir);
    expect(bundle.package).toBe("dsh-aviary");
    expect(bundle.version).toBe("1.2.3");
    expect(Object.keys(bundle.files).sort()).toEqual(["aviary.mjs", "aviary.py", "lib/index.js", "lib/rpc.js", "package.json"]);
  });
});
