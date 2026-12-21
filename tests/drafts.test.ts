import { describe, expect, it } from "vitest";
import { clearDraft, readDraft, writeDraft } from "../src/lib/drafts";
import { hydratePreferences } from "../src/lib/prefs";

const SCOPE = "fennel/dsh-agent-host:9207|fm-app-1";

describe("composer drafts", () => {
  it("keeps a draft per person and session scope, and clears it when empty", () => {
    expect(readDraft(SCOPE, "avery")).toBe("");
    writeDraft(SCOPE, "half a thought", "avery");
    expect(readDraft(SCOPE, "avery")).toBe("half a thought");
    expect(readDraft("other|scope", "avery")).toBe("");
    expect(readDraft(SCOPE, "diana")).toBe("");
    expect(window.localStorage.getItem(`aviary.user.avery.draft.${SCOPE}`)).toBe("half a thought");
    clearDraft(SCOPE, "avery");
    expect(readDraft(SCOPE, "avery")).toBe("");
    expect(window.localStorage.getItem(`aviary.user.avery.draft.${SCOPE}`)).toBeNull();
    // no scope or no person: the field just isn't remembered
    writeDraft(undefined, "not kept", "avery");
    writeDraft(SCOPE, "not kept either");
    expect(readDraft(SCOPE, "avery")).toBe("");
  });

  it("survives the boot preference hydration that clears the preference cache", () => {
    writeDraft(SCOPE, "still here after reload", "avery");
    hydratePreferences("avery", { scheme: "dark", railWidth: 380 });
    expect(readDraft(SCOPE, "avery")).toBe("still here after reload");
  });
});
