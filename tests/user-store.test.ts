import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The store reads its path at import, and writes a real file: each run gets its own data directory.
let store: typeof import("../server/user-store.mjs");
const dir = mkdtempSync(join(tmpdir(), "aviary-prefs-"));

beforeAll(async () => {
  process.env.AVIARY_PREFS = join(dir, "preferences.json");
  vi.resetModules();
  store = await import("../server/user-store.mjs");
});

afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe("the interim user store", () => {
  it("assumes one deployable principal, with an avatar and the admin role by default", () => {
    expect(store.CURRENT_USER).toMatchObject({ id: "avery", name: "Avery Quinn", role: "admin" });
    expect(store.CURRENT_USER.avatar).toBe("https://id.example/avery.png");
  });

  it("starts empty and persists only the known preferences", () => {
    expect(store.readPreferences("avery")).toEqual({});
    const saved = store.writePreferences("avery", {
      scheme: "dark",
      typeScale: "lg",
      accentHue: 270,
      railWidth: 368,
      railCollapsed: true,
      panelWidth: 452,
      voiceMode: "transcript",
      speechVoiceId: "voice-warm",
      speechLanguage: "zh-CN",
      selection: { agentId: "fennel", runtimeId: "dsh-fennel", sessionId: "s1" },
      hiddenAgents: ["willow", "willow", "hazel"],
      pinnedSessions: ["coral/aerie-main|s1", "coral/aerie-main|s1", 7, "x".repeat(241)],
      chatHues: { s1: 90, bad: 500 },
      privacyMode: "public",
      sessionSensitivity: { "coral/aerie-main|s1": true, "fennel/dsh|s2": false, bad: "yes" },
      // not a preference: never stored
      token: "secret",
    });
    expect(saved).toEqual({
      scheme: "dark",
      typeScale: "lg",
      accentHue: 270,
      railWidth: 368,
      railCollapsed: true,
      panelWidth: 452,
      voiceMode: "transcript",
      speechVoiceId: "voice-warm",
      speechLanguage: "zh-CN",
      selection: { agentId: "fennel", runtimeId: "dsh-fennel", sessionId: "s1" },
      hiddenAgents: ["willow", "hazel"],
      pinnedSessions: ["coral/aerie-main|s1"],
      chatHues: { s1: 90 },
      privacyMode: "public",
      sessionSensitivity: { "coral/aerie-main|s1": true, "fennel/dsh|s2": false },
    });
    expect(store.readPreferences("avery")).toEqual(saved);
    // the file is the durable copy, readable as JSON
    const file = JSON.parse(readFileSync(join(dir, "preferences.json"), "utf8")) as Record<string, unknown>;
    expect(file.avery).toEqual(saved);
  });

  it("coerces invalid values instead of trusting the browser", () => {
    expect(
      store.sanitizePreferences({
        scheme: "midnight",
        typeScale: "huge",
        accentHue: 900,
        railWidth: 10,
        panelWidth: "wide",
        voiceMode: "shout",
        selection: { agentId: "", runtimeId: "r" },
        hiddenAgents: [1, "x", ""],
        pinnedSessions: [1, "a/b|s", "a/b|s", ""],
        chatHues: "nope",
        privacyMode: "secret",
        sessionSensitivity: { good: true, bad: "yes", "": false },
      }),
    ).toEqual({ hiddenAgents: ["x"], pinnedSessions: ["a/b|s"], sessionSensitivity: { good: true } });
    const pinnedMany = Array.from({ length: 60 }, (_, index) => `a/b|s${index}`);
    expect(store.sanitizePreferences({ pinnedSessions: pinnedMany }).pinnedSessions).toEqual(pinnedMany.slice(0, 50));
    // the panel may be dragged wide on a large window, but never past its stored ceiling
    expect(store.sanitizePreferences({ panelWidth: 1200 })).toEqual({ panelWidth: 1200 });
    expect(store.sanitizePreferences({ panelWidth: 1601 })).toEqual({});
    expect(store.sanitizePreferences({ panelWidth: 319 })).toEqual({});
    expect(store.sanitizePreferences({ railCollapsed: true })).toEqual({ railCollapsed: true });
    expect(store.sanitizePreferences({ railCollapsed: "yes" })).toEqual({});
    expect(store.sanitizePreferences({ railCollapsed: false })).toEqual({});
    expect(store.sanitizePreferences({ speechVoiceId: "voice-warm" })).toEqual({ speechVoiceId: "voice-warm" });
    expect(store.sanitizePreferences({ speechVoiceId: "system" })).toEqual({ speechVoiceId: "system" });
    expect(store.sanitizePreferences({ speechVoiceId: "voice warm!" })).toEqual({});
    expect(store.sanitizePreferences({ speechVoiceId: 42 })).toEqual({});
    expect(store.sanitizePreferences({ speechLanguage: "zh-CN" })).toEqual({ speechLanguage: "zh-CN" });
    expect(store.sanitizePreferences({ speechLanguage: "zh_HK" })).toEqual({ speechLanguage: "zh_HK" });
    expect(store.sanitizePreferences({ speechLanguage: "not a locale" })).toEqual({});
    expect(store.sanitizePreferences({ speechLanguage: 42 })).toEqual({});
  });

  it("keeps only the notes group preference, never note content", () => {
    expect(
      store.sanitizePreferences({
        notes: { expanded: true, selected: "note_1", entries: [{ text: "secret" }], content: "x" },
      }),
    ).toEqual({ notes: { expanded: true, selected: "note_1" } });
    expect(store.sanitizePreferences({ notes: { expanded: "yes", selected: "n".repeat(121) } })).toEqual({});
    expect(store.sanitizePreferences({ notes: ["note_1"] })).toEqual({});
  });

  describe("read marks", () => {
    const key = "hazel/dsh-hazel|aviary-1";
    const at = (seconds: number) => new Date(Date.parse("2026-12-12T10:00:00.000Z") + seconds * 1000).toISOString();

    it("starts with nothing read, and keeps marks out of the preference snapshot", () => {
      expect(store.readReads("avery")).toEqual({});
      expect(store.mergeReads("avery", { [key]: { id: "a-2", at: at(3), u: at(3) } })).toEqual({ [key]: { id: "a-2", at: at(3), u: at(3) } });
      // a window saving its choices must not wipe how far the person has read
      expect(store.writePreferences("avery", { scheme: "dark" })).toEqual({ scheme: "dark" });
      expect(store.readReads("avery")).toEqual({ [key]: { id: "a-2", at: at(3), u: at(3) } });
      expect(store.readPreferences("avery")).toEqual({ scheme: "dark" });
    });

    it("merges a mark forward only, so a window that was behind cannot undo one that read further", () => {
      // the phone was behind: it read less of the chat than the desktop already had
      expect(store.mergeReads("avery", { [key]: { id: "a-1", at: at(1), u: at(50) } })[key]).toEqual({ id: "a-2", at: at(3), u: at(50) });
      // the desktop read on: the line and the time both move
      expect(store.mergeReads("avery", { [key]: { id: "a-9", at: at(90), u: at(91) } })[key]).toEqual({ id: "a-9", at: at(90), u: at(91) });
      // and the phone, still behind, changes nothing
      expect(store.mergeReads("avery", { [key]: { id: "a-1", at: at(1), u: at(50) } })[key]).toEqual({ id: "a-9", at: at(90), u: at(91) });
    });

    it("adds another window's chats without touching the rest", () => {
      const other = "fennel/dsh-fennel|aviary-7";
      expect(store.mergeReads("avery", { [other]: { u: at(10) } })).toEqual({
        [key]: { id: "a-9", at: at(90), u: at(91) },
        [other]: { u: at(10) },
      });
    });

    it("keeps each person's marks apart", () => {
      expect(store.mergeReads("diana", { [key]: { u: at(1) } })).toEqual({ [key]: { u: at(1) } });
      expect(store.readReads("avery")[key]).toEqual({ id: "a-9", at: at(90), u: at(91) });
    });

    it("drops what is not a mark, and forgets marks nobody has touched for 45 days", () => {
      const now = Date.parse("2026-12-12T10:00:00.000Z");
      const cleaned = store.sanitizeReads(
        {
          ok: { id: "a-1", at: "2026-12-12T10:00:00+00:00", u: "2026-12-12T10:00:00.000Z", extra: "dropped" },
          stale: { u: new Date(now - 46 * 24 * 60 * 60 * 1000).toISOString() },
          noTime: { id: "a-1" },
          badTime: { u: "soon" },
          notAnObject: "x",
        },
        now,
      );
      expect(cleaned).toEqual({ ok: { id: "a-1", at: "2026-12-12T10:00:00.000Z", u: "2026-12-12T10:00:00.000Z" } });
    });

    it("keeps the newest marks past the cap", () => {
      const many = Object.fromEntries(Array.from({ length: 600 }, (_, index) => [`a/r|s${index}`, { u: at(index) }]));
      const kept = store.sanitizeReads(many);
      expect(Object.keys(kept)).toHaveLength(500);
      expect(kept["a/r|s599"]).toEqual({ u: at(599) });
      expect(kept["a/r|s99"]).toBeUndefined();
    });
  });

  describe("acknowledged failed turns", () => {
    const scope = "maple/dsh-agent-host:9206|sess-0004";
    const sig = '["2026-12-16T08:00:00.000Z","QUOTA",4,"Insufficient Balance"]';
    const newer = '["2026-12-16T09:00:00.000Z","QUOTA",5,"Insufficient Balance"]';

    it("unions acknowledgements per chat and survives a preference save", () => {
      expect(store.readAcks("avery")).toEqual({});
      expect(store.mergeAcks("avery", { [scope]: [sig] })).toEqual({ [scope]: [sig] });
      expect(store.mergeAcks("avery", { [scope]: [newer] })).toEqual({ [scope]: [sig, newer] });
      // a window saving its choices must not wipe what this person acknowledged
      expect(store.writePreferences("avery", { scheme: "light" })).toEqual({ scheme: "light" });
      expect(store.readAcks("avery")).toEqual({ [scope]: [sig, newer] });
      expect(store.readPreferences("avery")).toEqual({ scheme: "light" });
    });

    it("keeps each person's acknowledgements apart and drops malformed signatures", () => {
      expect(store.mergeAcks("diana", { [scope]: [sig] })).toEqual({ [scope]: [sig] });
      expect(store.readAcks("avery")).toEqual({ [scope]: [sig, newer] });
      expect(store.sanitizeAcks({ [scope]: [sig, sig, 42, "", "x".repeat(2000)], bad: "x", empty: [] })).toEqual({
        [scope]: [sig],
      });
    });
  });

  it("reads a malformed store as no choices rather than failing the bridge", () => {
    const file = join(dir, "broken.json");
    process.env.AVIARY_PREFS = file;
    vi.resetModules();
    return import("../server/user-store.mjs").then((fresh) => {
      expect(fresh.readPreferences("avery")).toEqual({});
    });
  });
});
