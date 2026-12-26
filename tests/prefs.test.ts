import { afterEach, describe, expect, it, vi } from "vitest";
import {
  hydratePreferences,
  readAllPreferences,
  readChatHue,
  readHiddenAgents,
  readNotesPreference,
  readPanelWidth,
  readPinnedSessions,
  readPrivacyMode,
  readRailCollapsed,
  readScheme,
  readSelection,
  readSessionSensitivity,
  readSpeechLanguage,
  readSpeechVoiceId,
  readVoiceMode,
  setPreferenceSink,
  writeChatHue,
  writeHiddenAgents,
  writeNotesPreference,
  writePanelWidth,
  writePinnedSessions,
  writeRailCollapsed,
  writePrivacyMode,
  writeScheme,
  writeSelection,
  writeSessionSensitivity,
  writeSpeechLanguage,
  writeSpeechVoiceId,
  writeVoiceMode,
} from "../src/lib/prefs";

afterEach(() => setPreferenceSink(undefined));

describe("user-scoped preferences", () => {
  it("writes under the user and reads the old unscoped key as the migration source", () => {
    window.localStorage.setItem("aviary.scheme", "light");
    expect(readScheme("avery")).toBe("light");
    writeScheme("dark", "avery");
    expect(window.localStorage.getItem("aviary.user.avery.scheme")).toBe("dark");
    expect(readScheme("avery")).toBe("dark");
  });

  it("does not resurrect a cleared choice from the migration key", () => {
    window.localStorage.setItem("aviary.chat.s.s1", "90");
    writeChatHue("s1", undefined, "avery");
    expect(window.localStorage.getItem("aviary.chat.s.s1")).toBeNull();
    expect(readChatHue("s1", "avery")).toBeUndefined();
  });

  it("keeps the collapsed rail as a preference and hydrates it", () => {
    expect(readRailCollapsed("avery")).toBe(false);
    writeRailCollapsed(true, "avery");
    expect(readRailCollapsed("avery")).toBe(true);
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBe("1");
    expect(readAllPreferences("avery")).toMatchObject({ railCollapsed: true });
    writeRailCollapsed(false, "avery");
    expect(readRailCollapsed("avery")).toBe(false);
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBeNull();

    hydratePreferences("avery", { scheme: "dark", railCollapsed: true });
    expect(readRailCollapsed("avery")).toBe(true);
    // a hydration without the flag clears a stale collapse
    hydratePreferences("avery", { scheme: "dark" });
    expect(readRailCollapsed("avery")).toBe(false);
  });

  it("accepts a wide content panel (up to its stored ceiling) and rejects out-of-range values", () => {
    writePanelWidth(1200, "avery");
    expect(readPanelWidth("avery")).toBe(1200);
    window.localStorage.setItem("aviary.user.avery.panelWidth", "1601");
    expect(readPanelWidth("avery")).toBeUndefined();
    window.localStorage.setItem("aviary.user.avery.panelWidth", "319");
    expect(readPanelWidth("avery")).toBeUndefined();
  });

  it("keeps the selection, voice mode, hidden agents and every session colour in the snapshot", () => {
    writeSelection({ agentId: "fennel", runtimeId: "dsh", sessionId: "s1" }, "avery");
    writeVoiceMode("transcript", "avery");
    writeSpeechVoiceId("voice-warm", "avery");
    writeHiddenAgents(["willow", "willow"], "avery");
    writeChatHue("s1", 90, "avery");
    writeChatHue("s2", 225, "avery");
    expect(readAllPreferences("avery")).toMatchObject({
      scheme: null,
      typeScale: "md",
      voiceMode: "transcript",
      speechVoiceId: "voice-warm",
      selection: { agentId: "fennel", runtimeId: "dsh", sessionId: "s1" },
      hiddenAgents: ["willow"],
      chatHues: { s1: 90, s2: 225 },
    });
    expect(readHiddenAgents("avery")).toEqual(["willow"]);
  });

  it("keeps pinned session scopes in order, cleans malformed entries and hydrates them", () => {
    expect(readPinnedSessions("avery")).toEqual([]);
    writePinnedSessions(["coral/aerie-main|s2", "coral/aerie-main|s1", "coral/aerie-main|s2", "", "x".repeat(241)], "avery");
    expect(readPinnedSessions("avery")).toEqual(["coral/aerie-main|s2", "coral/aerie-main|s1"]);
    expect(readAllPreferences("avery").pinnedSessions).toEqual([
      "coral/aerie-main|s2",
      "coral/aerie-main|s1",
    ]);
    expect(window.localStorage.getItem("aviary.user.avery.pinnedSessions")).toBe(
      JSON.stringify(["coral/aerie-main|s2", "coral/aerie-main|s1"]),
    );

    // a malformed cache value is ignored, and the shelf stays bounded
    window.localStorage.setItem("aviary.user.avery.pinnedSessions", JSON.stringify(["a/b|c", 3, null]));
    expect(readPinnedSessions("avery")).toEqual(["a/b|c"]);
    writePinnedSessions(Array.from({ length: 60 }, (_, index) => `a/b|s${index}`), "avery");
    expect(readPinnedSessions("avery")).toHaveLength(50);

    hydratePreferences("avery", { pinnedSessions: ["fennel/dsh|s9", "fennel/dsh|s9"] });
    expect(readPinnedSessions("avery")).toEqual(["fennel/dsh|s9"]);
    // a hydration without pins clears the stale shelf
    hydratePreferences("avery", {});
    expect(readPinnedSessions("avery")).toEqual([]);
  });

  it("keeps the privacy mode and per-session overrides in the snapshot and hydration", () => {
    expect(readPrivacyMode("avery")).toBe("private");
    expect(readSessionSensitivity("avery")).toEqual({});
    writePrivacyMode("public", "avery");
    writeSessionSensitivity({ "coral/aerie-main|s1": true, "coral/aerie-main|s2": false }, "avery");
    expect(readAllPreferences("avery")).toMatchObject({
      privacyMode: "public",
      sessionSensitivity: { "coral/aerie-main|s1": true, "coral/aerie-main|s2": false },
    });
    writePrivacyMode("private", "avery");
    expect(readAllPreferences("avery").privacyMode).toBeUndefined();
    expect(readPrivacyMode("avery")).toBe("private");

    hydratePreferences("avery", {
      privacyMode: "public",
      sessionSensitivity: { "coral/aerie-main|s1": false },
    });
    expect(readPrivacyMode("avery")).toBe("public");
    expect(readSessionSensitivity("avery")).toEqual({ "coral/aerie-main|s1": false });
  });

  it("keeps the notes group's open state and last note in the snapshot and hydration", () => {
    expect(readNotesPreference("avery")).toEqual({});
    writeNotesPreference({ expanded: true, selected: "note_1" }, "avery");
    expect(readNotesPreference("avery")).toEqual({ expanded: true, selected: "note_1" });
    expect(readAllPreferences("avery").notes).toEqual({ expanded: true, selected: "note_1" });
    // a malformed or overlong cache value is ignored, never handed on
    window.localStorage.setItem("aviary.user.avery.notes", JSON.stringify({ expanded: "yes", selected: "n".repeat(121) }));
    expect(readNotesPreference("avery")).toEqual({});
    hydratePreferences("avery", { notes: { expanded: true, selected: "note_2" } });
    expect(readNotesPreference("avery")).toEqual({ expanded: true, selected: "note_2" });
    hydratePreferences("avery", {});
    expect(readNotesPreference("avery")).toEqual({});
  });

  it("keeps the read-aloud voice in the snapshot and hydration, rejecting malformed ids", () => {
    expect(readSpeechVoiceId("avery")).toBeUndefined();
    writeSpeechVoiceId("voice-warm", "avery");
    expect(readSpeechVoiceId("avery")).toBe("voice-warm");
    expect(readAllPreferences("avery").speechVoiceId).toBe("voice-warm");
    window.localStorage.setItem("aviary.user.avery.speechVoiceId", "voice warm!");
    expect(readSpeechVoiceId("avery")).toBeUndefined();
    hydratePreferences("avery", { speechVoiceId: "system" });
    expect(readSpeechVoiceId("avery")).toBe("system");
    hydratePreferences("avery", {});
    expect(readSpeechVoiceId("avery")).toBeUndefined();
  });

  it("keeps the recognition language in the snapshot and hydration", () => {
    expect(readSpeechLanguage("avery")).toBeUndefined();
    writeSpeechLanguage("zh-CN", "avery");
    expect(readSpeechLanguage("avery")).toBe("zh-CN");
    expect(readAllPreferences("avery").speechLanguage).toBe("zh-CN");
    writeSpeechLanguage("not a locale", "avery");
    expect(readSpeechLanguage("avery")).toBeUndefined();
    hydratePreferences("avery", { speechLanguage: "zh-HK" });
    expect(readSpeechLanguage("avery")).toBe("zh-HK");
    hydratePreferences("avery", {});
    expect(readSpeechLanguage("avery")).toBeUndefined();
  });

  it("notifies the bridge sink on a user write, but not while hydrating", () => {
    const sink = vi.fn();
    setPreferenceSink(sink);
    writeScheme("light", "avery");
    expect(sink).toHaveBeenCalledWith("avery");
    sink.mockClear();
    hydratePreferences("avery", { scheme: "dark", chatHues: { s1: 90 } });
    expect(sink).not.toHaveBeenCalled();
  });

  it("hydrates the cache from the server and removes the pre-user keys once merged", () => {
    window.localStorage.setItem("aviary.scheme", "light");
    window.localStorage.setItem("aviary.chat.s.s1", "225");
    hydratePreferences("avery", {
      scheme: "dark",
      typeScale: "lg",
      voiceMode: "both",
      selection: { agentId: "a", runtimeId: "r" },
      hiddenAgents: ["hazel"],
      chatHues: { s1: 90, s2: 225 },
    });
    expect(readScheme("avery")).toBe("dark");
    expect(readVoiceMode("avery")).toBe("both");
    expect(readChatHue("s1", "avery")).toBe(90);
    expect(readSelection("avery")).toEqual({ agentId: "a", runtimeId: "r" });
    expect(readHiddenAgents("avery")).toEqual(["hazel"]);
    expect(window.localStorage.getItem("aviary.scheme")).toBeNull();
    expect(window.localStorage.getItem("aviary.chat.s.s1")).toBeNull();
  });

  it("hydrates preferences without touching the other per-user caches", () => {
    const kept: Record<string, string> = {
      "aviary.user.avery.content": '{"version":5,"open":true,"sessions":{}}',
      "aviary.user.avery.transcripts": '{"version":1,"sessions":{}}',
      "aviary.user.avery.fleet": '{"version":1,"agents":[]}',
      "aviary.user.avery.reads": '{"a/r|s":{"u":"2026-12-16T10:00:00.000Z"}}',
      "aviary.user.avery.acks": '{"a/r|s":["sig"]}',
      "aviary.user.avery.stream": "42",
      "aviary.user.avery.draft.fennel/dsh-fennel|s1": "half a thought",
    };
    for (const [key, value] of Object.entries(kept)) window.localStorage.setItem(key, value);
    window.localStorage.setItem("aviary.user.avery.scheme", "light");
    window.localStorage.setItem("aviary.user.avery.chat.s.s1", "90");

    hydratePreferences("avery", { scheme: "dark", railWidth: 380 });

    for (const [key, value] of Object.entries(kept)) {
      expect(window.localStorage.getItem(key)).toBe(value);
    }
    expect(window.localStorage.getItem("aviary.user.avery.scheme")).toBe("dark");
    expect(window.localStorage.getItem("aviary.user.avery.railWidth")).toBe("380");
    expect(window.localStorage.getItem("aviary.user.avery.chat.s.s1")).toBeNull();
  });
});
