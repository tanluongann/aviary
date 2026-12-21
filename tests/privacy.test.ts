import { describe, expect, it } from "vitest";
import {
  hasSensitiveTag,
  hiddenForSession,
  hiddenInPublic,
  isSensitiveSession,
  sensitiveLabel,
  sensitiveTag,
  visibleSessionMap,
} from "../src/lib/privacy";
import { pushHiddenFor, sessionIsSensitive } from "../server/privacy.mjs";
import type { Session } from "../src/types";

const session = (id: string, tags?: string[]): Session => ({
  id,
  title: id,
  primary: false,
  acceptsTurns: true,
  origin: "session",
  ...(tags ? { tags } : {}),
  items: [],
  artifacts: [],
  approvals: [],
  createdAt: "2026-12-16T00:00:00Z",
  asOf: "2026-12-16T00:00:00Z",
});

describe("session sensitivity and public mode", () => {
  it("recognises nsfw and intimate tags case-insensitively, and nothing else", () => {
    expect(sensitiveTag(["infra", "NSFW"])).toBe("nsfw");
    expect(sensitiveTag(["Intimate"])).toBe("intimate");
    expect(sensitiveTag(["private", "research"])).toBeUndefined();
    expect(sensitiveTag(undefined)).toBeUndefined();
    expect(hasSensitiveTag(["intimate"])).toBe(true);
  });

  it("lets a per-user override win over the agent's tag", () => {
    const scope = "coral/aerie-main|s1";
    expect(isSensitiveSession(scope, ["nsfw"], undefined)).toBe(true);
    expect(isSensitiveSession(scope, ["nsfw"], { [scope]: false })).toBe(false);
    expect(isSensitiveSession(scope, undefined, { [scope]: true })).toBe(true);
    expect(sensitiveLabel(scope, ["nsfw"], { [scope]: true })).toBe("nsfw");
    expect(sensitiveLabel(scope, undefined, { [scope]: true })).toBe("nsfw");
    expect(sensitiveLabel(scope, ["nsfw"], { [scope]: false })).toBeUndefined();
  });

  it("hides only in public mode, and only sensitive sessions", () => {
    const scope = "coral/aerie-main|s1";
    expect(hiddenInPublic("public", scope, ["intimate"])).toBe(true);
    expect(hiddenInPublic("private", scope, ["intimate"])).toBe(false);
    expect(hiddenInPublic("public", scope, ["infra"])).toBe(false);
    expect(hiddenInPublic("public", scope, ["intimate"], { [scope]: false })).toBe(false);
    expect(hiddenInPublic("public", scope, undefined, { [scope]: true })).toBe(true);
  });

  it("filters a runtime map per session and leaves other maps intact", () => {
    const normal = session("normal");
    const hidden = session("private-chat", ["nsfw"]);
    const map = visibleSessionMap("public", {}, {
      "coral/aerie-main": [normal, hidden],
      "fennel/dsh": [session("work", ["infra"])],
    });
    expect(map["coral/aerie-main"].map((item) => item.id)).toEqual(["normal"]);
    expect(map["fennel/dsh"].map((item) => item.id)).toEqual(["work"]);
    expect(hiddenForSession("public", {}, "coral/aerie-main", hidden)).toBe(true);
    expect(hiddenForSession("private", {}, "coral/aerie-main", hidden)).toBe(false);
  });

  it("uses the same rule for bridge push notices", () => {
    expect(sessionIsSensitive(["NSFW"])).toBe(true);
    expect(sessionIsSensitive(["work"])).toBe(false);
    const scope = "coral/aerie-main|s1";
    expect(pushHiddenFor({ privacyMode: "public" }, scope, true)).toBe(true);
    expect(pushHiddenFor({ privacyMode: "private" }, scope, true)).toBe(false);
    expect(pushHiddenFor({ privacyMode: "public", sessionSensitivity: { [scope]: false } }, scope, true)).toBe(false);
    expect(pushHiddenFor({ privacyMode: "public", sessionSensitivity: { [scope]: true } }, scope, false)).toBe(true);
  });
});
