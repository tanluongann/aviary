// @vitest-environment node
// The roster store, the DSH/aerie metadata importer and the agent-facing directory builder.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectRoster, parseAerieAgentYaml, parseAgentsMarkdown } from "../server/roster-import.mjs";
import { createRosterStore } from "../server/roster-store.mjs";
import { createA2APolicy } from "../server/a2a-policy.mjs";
import { buildDirectory } from "../server/a2a-directory.mjs";

const dirs: string[] = [];
const tempDir = () => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-roster-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("the roster store", () => {
  it("stores public profiles with bounded, deduped skills/expertise and persists across reopen", () => {
    const path = join(tempDir(), "roster.json");
    const store = createRosterStore({ storePath: path });
    const profile = store.update("example", {
      role: "  infrastructure   agent ",
      introduction: "Keeps the lights on.",
      skills: ["tailscale", "tailscale", " observability ", ""],
      expertise: ["networking"],
    });
    expect(profile).toMatchObject({
      id: "example",
      role: "infrastructure agent",
      introduction: "Keeps the lights on.",
      skills: ["tailscale", "observability"],
      expertise: ["networking"],
    });
    expect(profile.updatedAt).toBeTruthy();
    const reopened = createRosterStore({ storePath: path });
    expect(reopened.get("example")).toMatchObject({ role: "infrastructure agent", skills: ["tailscale", "observability"] });
    expect(reopened.snapshot().agents.example.id).toBe("example");
  });

  it("keeps an existing field when a patch only updates another", () => {
    const store = createRosterStore({ storePath: join(tempDir(), "roster.json") });
    store.update("example", { role: "ops", skills: ["a"] });
    store.update("example", { introduction: "hello" });
    expect(store.get("example")).toMatchObject({ role: "ops", skills: ["a"], introduction: "hello" });
  });

  it("removes a profile for a deleted agent without touching the others", () => {
    const path = join(tempDir(), "roster.json");
    const store = createRosterStore({ storePath: path });
    store.update("example", { role: "ops" });
    store.update("partner", { role: "media" });
    expect(store.remove("example")).toBe(true);
    expect(store.remove("example")).toBe(false);
    expect(store.get("example")).toBeUndefined();
    expect(store.get("partner")).toMatchObject({ role: "media" });
    // the deletion persists across reopen
    expect(createRosterStore({ storePath: path }).snapshot().agents).toEqual({
      partner: expect.objectContaining({ id: "partner", role: "media" }),
    });
  });
});

describe("the roster importer", () => {
  it("parses a DSH Role line and an aerie agent.yaml description/skills", () => {
    expect(
      parseAgentsMarkdown("# AGENTS.md — Example\n\n## Identity\n\n- **Role:** infrastructure agent — homelab,\n  fleet ops (monitoring, certs).\n- **Who you are:** private persona text.\n"),
    ).toEqual({ role: "infrastructure agent — homelab, fleet ops (monitoring, certs)." });
    expect(
      parseAerieAgentYaml(
        "agent_id: example\ndescription: \"Creative partner — books and context.\"\nskills_allowlist:\n  - book-summary\n  - modernkings\ntool_policy:\n  allowed_commands: [ls]\n",
      ),
    ).toEqual({ description: "Creative partner — books and context.", skills: ["book-summary", "modernkings"] });
  });

  it("collects safe directory facts and omits persona/intimacy and boilerplate skills", () => {
    const root = tempDir();
    const dsh = join(root, "dsh");
    mkdirSync(join(dsh, "example", "skills", "fleet-ops"), { recursive: true });
    mkdirSync(join(dsh, "example", "skills", "a2a-agent-messaging"), { recursive: true });
    mkdirSync(join(dsh, "example", "skills", "personality-example"), { recursive: true });
    mkdirSync(join(dsh, "example", "skills", "the-bond"), { recursive: true });
    mkdirSync(join(dsh, "example", "skills", "observability"), { recursive: true });
    writeFileSync(join(dsh, "example", "AGENTS.md"), "- **Role:** infrastructure agent — fleet ops.\n- **Who you are:** secret.\n");
    const aerie = join(root, "aerie");
    mkdirSync(join(aerie, "partner"), { recursive: true });
    writeFileSync(
      join(aerie, "partner", "agent.yaml"),
      "description: Creative and knowledge-work partner.\nskills_allowlist:\n  - book-summary\n",
    );
    const roster = collectRoster({
      dshRoot: dsh,
      aerieRoot: aerie,
      overrides: { example: { introduction: "Curated intro", expertise: ["networking"] } },
    });
    expect(roster.agents.example).toMatchObject({
      role: "infrastructure agent — fleet ops.",
      introduction: "Curated intro",
      skills: ["fleet-ops", "observability"],
      expertise: ["networking"],
    });
    expect(roster.agents.partner).toMatchObject({
      role: "Creative and knowledge-work partner",
      introduction: "Creative and knowledge-work partner.",
      skills: ["book-summary"],
    });
    expect(JSON.stringify(roster)).not.toContain("secret");
    expect(JSON.stringify(roster)).not.toContain("the-bond");
    expect(JSON.stringify(roster)).not.toContain("a2a-agent-messaging");
  });
});

describe("the agent-facing directory", () => {
  it("reports allowed peers, interests, profiles and reasons for blocked pairs", () => {
    const dir = tempDir();
    const policy = createA2APolicy({ storePath: join(dir, "policy.json") });
    policy.write({
      version: 1,
      enabled: true,
      owner: "avery",
      sharingMatrix: {
        owner: "avery",
        never_share: ["health"],
        cells: [
          { from_agent: "dusk", to: { user: "avery", agent: "willow" } },
          { from_agent: "dusk", to: { user: "avery" } },
        ],
      },
      interests: {
        willow: { wants: ["design", "avatars"], wantsFrom: { dusk: ["avatar"] } },
        hazel: { wants: ["books"] },
      },
    });
    const profiles = {
      dusk: { id: "dusk", role: "orchestrator", introduction: "Coordinates the fleet.", skills: ["planning"], expertise: ["strategy"] },
      willow: { id: "willow", role: "media agent", introduction: "Makes images.", skills: ["comfyui"], expertise: ["design"] },
      hazel: { id: "hazel", role: "assistant", introduction: "Helps with books.", skills: [], expertise: [] },
    };
    const directory = buildDirectory({
      policy,
      selfId: "dusk",
      selfName: "Dusk",
      agents: [
        { id: "dusk", name: "Dusk" },
        { id: "willow", name: "Willow", online: true },
        { id: "hazel", name: "Hazel" },
      ],
      humans: [{ id: "avery", name: "Avery" }],
      profiles,
    });
    expect(directory.self).toMatchObject({
      id: "dusk",
      name: "Dusk",
      profile: { role: "orchestrator" },
      interests: {},
      neverShare: ["health"],
    });
    const willow = directory.agents.find((agent: any) => agent.id === "willow");
    expect(willow).toMatchObject({
      id: "willow",
      canMessage: true,
      online: true,
      profile: { role: "media agent", introduction: "Makes images.", expertise: ["design"] },
      interests: { wants: ["design", "avatars"], wantsFrom: { dusk: ["avatar"] } },
      outbound: { allowed: true },
    });
    expect(willow).not.toHaveProperty("targetPolicy");
    const hazel = directory.agents.find((agent: any) => agent.id === "hazel");
    expect(hazel).toMatchObject({ canMessage: false, reason: "no_matrix_cell" });
    expect(directory.humans).toContainEqual(
      expect.objectContaining({ id: "avery", canMessage: true, outbound: { allowed: true } }),
    );
  });

  it("reports a disabled channel when no access is enabled", () => {
    const dir = tempDir();
    const policy = createA2APolicy({ storePath: join(dir, "policy.json") });
    policy.write({
      version: 1,
      enabled: false,
      owner: "avery",
      sharingMatrix: { owner: "avery", never_share: [], cells: [{ from_agent: "dusk", to: { agent: "willow" } }] },
      interests: {},
    });
    const directory = buildDirectory({
      policy,
      selfId: "dusk",
      agents: [{ id: "willow" }],
      humans: [],
      profiles: {},
    });
    expect(directory.agents.find((a: any) => a.id === "willow")).toMatchObject({
      canMessage: false,
      canDigest: false,
      reason: "a2a_disabled",
    });
  });
});
