// @vitest-environment node
// The A2A policy document: one authorization point for the channel. The access matrix is a yes/no
// edge granted by an admin (ticking the box is the approval); interests filter proactive sharing.

import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createA2APolicy, normalizeCellPatch, patchPolicy } from "../server/a2a-policy.mjs";

const dirs: string[] = [];
const store = () => {
  const dir = mkdtempSync(join(tmpdir(), "aviary-a2a-policy-"));
  dirs.push(dir);
  return join(dir, "a2a-policy.json");
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const basePolicy = (over: Record<string, unknown> = {}) => ({
  version: 1,
  enabled: true,
  owner: "avery",
  sharingMatrix: {
    owner: "avery",
    never_share: ["health"],
    cells: [{ from_agent: "dusk", to: { user: "avery", agent: "willow" }, basis: "admin approved" }],
  },
  interests: { willow: { wants: ["avatar"], wantsFrom: { dusk: ["avatar"] } } },
  ...over,
});

describe("the A2A policy store", () => {
  it("fails closed when the policy file is missing or disabled", () => {
    const policy = createA2APolicy({ storePath: store() });
    expect(policy.snapshot().enabled).toBe(false);
    expect(policy.evaluateOutbound({ from: { kind: "agent", id: "dusk" }, to: { kind: "agent", id: "willow" } }))
      .toMatchObject({ allowed: false, reason: "a2a_disabled" });
  });

  it("normalizes, persists and reloads the access matrix and interests", () => {
    const path = store();
    const policy = createA2APolicy({ storePath: path });
    const written = policy.write(basePolicy());
    expect(written.enabled).toBe(true);
    expect(written.sharingMatrix.cells[0]).toEqual({
      from_agent: "dusk",
      to: { user: "avery", agent: "willow" },
      basis: "admin approved",
    });
    expect(written).not.toHaveProperty("acceptPolicies");
    const reloaded = createA2APolicy({ storePath: path });
    expect(reloaded.interestsFor("willow")).toEqual({ wants: ["avatar"], wantsFrom: { dusk: ["avatar"] } });
    expect(reloaded.policyForAgent("dusk").outbound).toHaveLength(1);
    expect(reloaded.policyForAgent("dusk")).not.toHaveProperty("accept");
  });

  it("normalizes external peers and authenticates a bearer token only by its SHA-256 hash", () => {
    const path = store();
    const policy = createA2APolicy({ storePath: path });
    const hash = createHash("sha256").update("partner-secret").digest("hex");
    policy.write({ ...basePolicy(), externalPeers: [{ id: "partner", tokenHash: hash, enabled: true }] });
    expect(policy.authenticatePeer("partner-secret")).toMatchObject({ id: "partner", enabled: true });
    expect(policy.authenticatePeer("wrong")).toBeUndefined();
    expect(policy.snapshot().externalPeers).toEqual([
      expect.objectContaining({ id: "partner", tokenHash: hash, enabled: true }),
    ]);
    expect(() => policy.write({ ...basePolicy(), externalPeers: [{ id: "partner", tokenHash: "secret" }] })).toThrow(
      /tokenHash/,
    );
    expect(() => policy.write({ ...basePolicy(), externalPeers: [{ id: "bad-id", tokenHash: hash }] })).toThrow(
      /externalPeers/,
    );
  });

  it("refuses malformed writes rather than storing a broken gate", () => {
    const policy = createA2APolicy({ storePath: store() });
    expect(() => policy.write(basePolicy({ sharingMatrix: { cells: [{ from_agent: "a", to: {} }] } }))).toThrow(
      /to\.user or to\.agent/,
    );
    expect(() => policy.write(basePolicy({ sharingMatrix: { cells: [{ to: { agent: "b" } }] } }))).toThrow(
      /from_agent/,
    );
  });
});

describe("outbound access matrix", () => {
  let policy: ReturnType<typeof createA2APolicy>;
  const from = { kind: "agent", id: "dusk" };
  const to = { kind: "agent", id: "willow" };
  beforeEach(() => {
    policy = createA2APolicy({ storePath: store() });
    policy.write(basePolicy());
  });

  it("requires a directed access edge for an agent pair and rejects unknown pairs", () => {
    expect(policy.evaluateOutbound({ from, to })).toMatchObject({ allowed: true });
    expect(policy.evaluateOutbound({ from: { kind: "agent", id: "nobody" }, to })).toMatchObject({
      allowed: false,
      reason: "no_matrix_cell",
    });
    expect(policy.evaluateOutbound({ from: to, to: from })).toMatchObject({ allowed: false, reason: "no_matrix_cell" });
    expect(policy.evaluateOutbound({ from, to: from })).toMatchObject({ allowed: false, reason: "self_send" });
  });

  it("keeps never_share and filters proactive items by the target's interest cell", () => {
    expect(policy.evaluateOutbound({ from, to, topics: ["avatar"] })).toMatchObject({ allowed: true });
    expect(policy.evaluateOutbound({ from, to, topics: ["secrets"] })).toMatchObject({ allowed: true });
    expect(policy.evaluateOutbound({ from, to, topics: ["fleet", "health"] })).toMatchObject({
      allowed: false,
      reason: "never_share",
    });
    expect(policy.evaluateOutbound({ from, to, requestType: "message" })).toMatchObject({ allowed: true });
    const items = policy.evaluateOutbound({
      from,
      to,
      requestType: "digest.deliver",
      items: [{ item_id: "f1", topics: ["avatar"], text: "avatar work" }],
    });
    expect(items.allowed).toBe(true);
    expect(items.items).toHaveLength(1);
    expect(
      policy.evaluateOutbound({
        from,
        to,
        requestType: "digest.deliver",
        items: [{ item_id: "f2", topics: [], text: "untagged" }],
      }),
    ).toMatchObject({ allowed: false, reason: "no_shareable_items" });
    expect(
      policy.evaluateOutbound({
        from,
        to,
        requestType: "digest.deliver",
        items: [{ item_id: "f3", topics: ["fleet"], text: "not expected" }],
      }),
    ).toMatchObject({ allowed: false, reason: "no_shareable_items" });
  });

  it("accepts an access cell with no topic list", () => {
    const p = createA2APolicy({ storePath: store() });
    const written = p.write(
      basePolicy({
        sharingMatrix: { owner: "avery", never_share: [], cells: [{ from_agent: "dusk", to: { agent: "willow" } }] },
      }),
    );
    expect(written.sharingMatrix.cells[0]).toEqual({ from_agent: "dusk", to: { agent: "willow" } });
    expect(p.evaluateOutbound({ from, to })).toMatchObject({ allowed: true });
  });

  it("projects items: payload filter and link scrubbing (uncleared concept refs are removed)", () => {
    const result = policy.evaluateOutbound({
      from,
      to,
      requestType: "digest.deliver",
      items: [
        {
          item_id: "f1",
          topics: ["avatar"],
          text: "the avatar is ready",
          concept_refs: [
            { concept: "avatar-loop", topics: ["avatar"] },
            { concept: "health-score", topics: ["health"] },
          ],
        },
      ],
    });
    expect(result.allowed).toBe(true);
    expect(result.items?.[0]).toMatchObject({
      item_id: "f1",
      topics: ["avatar"],
      concept_refs: [{ concept: "avatar-loop", topics: ["avatar"] }],
      origin: { user: "avery", agent: "dusk" },
    });
    expect(result.items?.[0]).not.toHaveProperty("concept");
  });

  it("requires a directed access cell for humans too, including H2A and H2H", () => {
    const humanPolicy = createA2APolicy({ storePath: store() });
    humanPolicy.write(
      basePolicy({
        sharingMatrix: {
          owner: "avery",
          never_share: [],
          cells: [
            { from_user: "avery", to: { user: "avery", agent: "willow" } },
            { from_user: "avery", to: { user: "blair" } },
          ],
        },
      }),
    );
    const avery = { kind: "human", id: "avery" };
    expect(humanPolicy.evaluateOutbound({ from: avery, to })).toMatchObject({ allowed: true });
    expect(humanPolicy.evaluateOutbound({ from: avery, to: { kind: "human", id: "blair" } })).toMatchObject({
      allowed: true,
    });
    expect(humanPolicy.evaluateOutbound({ from: avery, to: { kind: "human", id: "someone" } })).toMatchObject({
      allowed: false,
      reason: "no_matrix_cell",
    });
    expect(humanPolicy.evaluateOutbound({ from: to, to: avery })).toMatchObject({
      allowed: false,
      reason: "no_matrix_cell",
    });
    expect(humanPolicy.snapshot().sharingMatrix.cells[0]).toEqual({
      from_user: "avery",
      to: { user: "avery", agent: "willow" },
    });
  });
});

describe("targeted policy edits", () => {
  const base = () => ({
    version: 1,
    enabled: true,
    owner: "avery",
    sharingMatrix: {
      owner: "avery",
      never_share: ["health"],
      cells: [
        { from_agent: "dusk", to: { user: "avery", agent: "willow" }, basis: "curated" },
        { from_agent: "hazel", to: { user: "avery", agent: "willow" } },
      ],
    },
    interests: { willow: { wants: ["avatar"], wantsFrom: { dusk: ["avatar"] } } },
    externalPeers: [],
  });

  it("grants and removes one edge, addresses it by its participants, and leaves every other cell alone", () => {
    const granted = patchPolicy(base(), { cells: [{ from: "willow", to: "dusk", access: true }] });
    expect(granted.sharingMatrix.cells).toEqual([
      { from_agent: "dusk", to: { user: "avery", agent: "willow" }, basis: "curated" },
      { from_agent: "hazel", to: { user: "avery", agent: "willow" } },
      // an agent target's cell names the owner, the way the console writes it
      { from_agent: "willow", to: { user: "avery", agent: "dusk" } },
    ]);
    const removed = patchPolicy(granted, { cells: [{ from: "hazel", to: "willow", access: false }] });
    expect(removed.sharingMatrix.cells).toHaveLength(2);
    expect(removed.sharingMatrix.cells.some((cell) => cell.from_agent === "hazel")).toBe(false);
    // removing an edge that is not there is not an error, and changes nothing else
    expect(patchPolicy(removed, { cells: [{ from: "hazel", to: "willow", access: false }] })).toEqual(removed);
  });

  it("keeps interests apart from the edge: an edit may set one without the other", () => {
    const doc = base();
    // a cell's interests read "the row expects this from the column", the way the console edits them
    const willowFromDusk = { from: "willow", to: "dusk" };
    const onlyInterests = patchPolicy(doc, { cells: [{ ...willowFromDusk, interests: ["avatar", "design", "avatar"] }] });
    expect(onlyInterests.sharingMatrix.cells).toEqual(doc.sharingMatrix.cells);
    expect(onlyInterests.interests.willow).toEqual({ wants: ["avatar"], wantsFrom: { dusk: ["avatar", "design"] } });
    const cleared = patchPolicy(onlyInterests, { cells: [{ ...willowFromDusk, interests: [] }] });
    expect(cleared.interests.willow).toEqual({ wants: ["avatar"] });
    // the last expectation of a row drops the row, not its neighbours
    expect(patchPolicy({ ...doc, interests: { willow: { wantsFrom: { dusk: ["avatar"] } } } }, {
      cells: [{ ...willowFromDusk, interests: [] }],
    }).interests).toEqual({});
    // the same pair, the other way round, is a different cell
    expect(patchPolicy(doc, { cells: [{ from: "dusk", to: "willow", interests: ["design"] }] }).interests).toMatchObject({
      willow: { wants: ["avatar"], wantsFrom: { dusk: ["avatar"] } },
      dusk: { wantsFrom: { willow: ["design"] } },
    });
    // describing an edge again rewrites it where it sits; it does not move to the end of the list
    const onlyBasis = patchPolicy(doc, { cells: [{ from: "dusk", to: "willow", basis: "renewed" }] });
    expect(onlyBasis.sharingMatrix.cells).toEqual([
      { from_agent: "dusk", to: { user: "avery", agent: "willow" }, basis: "renewed" },
      { from_agent: "hazel", to: { user: "avery", agent: "willow" } },
    ]);
  });

  it("writes the cells of humans too: H2A, A2H and H2H", () => {
    const avery = { kind: "human" as const, id: "avery" };
    const doc = patchPolicy(base(), {
      cells: [
        { from: avery, to: { kind: "human", id: "blair" }, access: true },
        { from: { kind: "human", id: "blair" }, to: "willow", access: true, interests: ["design"] },
        { from: "willow", to: { kind: "human", id: "avery" }, access: true },
      ],
    });
    expect(doc.sharingMatrix.cells.slice(2)).toEqual([
      { from_user: "avery", to: { user: "blair" } },
      { from_user: "blair", to: { user: "avery", agent: "willow" } },
      { from_agent: "willow", to: { user: "avery" } },
    ]);
    expect(doc.interests.blair).toEqual({ wantsFrom: { willow: ["design"] } });
    const policy = createA2APolicy({ storePath: store() });
    policy.write(doc);
    expect(policy.evaluateOutbound({ from: avery, to: { kind: "human", id: "blair" } })).toMatchObject({ allowed: true });
    expect(policy.evaluateOutbound({ from: { kind: "agent", id: "willow" }, to: avery })).toMatchObject({ allowed: true });
    expect(policy.evaluateOutbound({ from: { kind: "agent", id: "dusk" }, to: avery })).toMatchObject({
      allowed: false,
      reason: "no_matrix_cell",
    });
  });

  it("sets the channel and never-share topics beside the cells, in one patch or alone", () => {
    const doc = patchPolicy(base(), { enabled: false, neverShare: ["health", "finances", "health"], cells: [{ from: "hazel", to: "willow", access: false }] });
    expect(doc.enabled).toBe(false);
    expect(doc.sharingMatrix.never_share).toEqual(["health", "finances"]);
    expect(doc.sharingMatrix.cells).toHaveLength(1);
    expect(doc).not.toHaveProperty("acceptPolicies");
    expect(patchPolicy(base(), { enabled: true }).sharingMatrix.cells).toHaveLength(2);
  });

  it("applies a patch to the stored policy and returns what it stored", () => {
    const path = store();
    const policy = createA2APolicy({ storePath: path });
    policy.write(basePolicy());
    const stored = policy.patch({
      cells: [{ from: "hazel", to: { kind: "agent", id: "willow" }, access: true }],
    });
    expect(stored.sharingMatrix.cells[1]).toEqual({ from_agent: "hazel", to: { user: "avery", agent: "willow" } });
    expect(createA2APolicy({ storePath: path }).snapshot().sharingMatrix.cells).toHaveLength(2);
    // a refused patch leaves the stored document untouched
    expect(() => policy.patch({ cells: [{ from: "hazel", to: "willow" }] })).toThrow(/access, interests or basis/);
    expect(policy.snapshot()).toEqual(stored);
  });

  it("refuses what it cannot apply, rather than storing half of it", () => {
    const doc = base();
    const refused: unknown[] = [
      undefined,
      {},
      { enabled: "yes" },
      { neverShare: "health" },
      { cell: { from: "dusk", to: "willow" } },
      { cells: "dusk>willow" },
      { cells: [{ from: "dusk", to: "dusk", access: true }] },
      { cells: [{ from: "dusk", to: { kind: "robot", id: "willow" }, access: true }] },
      { cells: [{ from: "dusk", to: "willow", access: "true" }] },
      { cells: [{ from: "dusk", to: "willow", interests: "avatar" }] },
      { cells: [{ from: "nobody", to: "willow", basis: "no edge yet" }] },
      { cells: [{ from: "dusk", to: "willow", access: false }, { to: "willow", access: true }] },
      // one spelling for a participant: {kind, id} or a bare id, never the stored cell's shape
      { cells: [{ from: { user: "avery" }, to: "willow", access: true }] },
      { cells: [{ from: "dusk", to: { agent: "willow" }, access: true }] },
    ];
    for (const edit of refused) expect(() => patchPolicy(doc, edit)).toThrow(/a2a policy:/);
    expect(doc).toEqual(base());
    expect(normalizeCellPatch({ from: { kind: "human", id: "avery" }, to: "willow", access: true, interests: ["x"] })).toEqual({
      from: { kind: "human", id: "avery" },
      to: { kind: "agent", id: "willow" },
      access: true,
      interests: ["x"],
    });
  });

  it("filters what a human receives proactively by the interests that human's row declares", () => {
    const policy = createA2APolicy({ storePath: store() });
    policy.write({
      ...base(),
      sharingMatrix: { owner: "avery", never_share: [], cells: [{ from_agent: "dusk", to: { user: "avery" } }] },
      interests: { avery: { wantsFrom: { dusk: ["avatar"] } } },
    });
    const share = (topics: string[]) =>
      policy.evaluateOutbound({
        from: { kind: "agent", id: "dusk" },
        to: { kind: "human", id: "avery" },
        requestType: "digest.deliver",
        items: [{ item_id: "f1", topics, text: "note" }],
      });
    expect(share(["avatar"]).items).toHaveLength(1);
    expect(share(["infra"])).toMatchObject({ allowed: false, reason: "no_shareable_items" });
    expect(share([])).toMatchObject({ allowed: false, reason: "no_shareable_items" });
  });
});

