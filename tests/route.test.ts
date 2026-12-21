import { describe, expect, it } from "vitest";
import {
  adminSectionPath,
  legacyAdminPath,
  readAdminSection,
  readRoute,
  sameRoute,
  writeRoute,
} from "../src/lib/route";

describe("the location is a route", () => {
  it("round-trips a conversation with its panel tab", () => {
    const route = {
      agent: "hazel",
      runtime: "dsh-hazel",
      session: "aviary-1",
      panel: true,
      tab: "url:https://example.com/a?b=1&c=2",
    };
    expect(readRoute(writeRoute(route))).toEqual(route);
  });

  it("round-trips a tab id with spaces and separators", () => {
    const tab = "artifact:panel notes #2.html";
    const search = writeRoute({ agent: "a", runtime: "r", session: "s", panel: true, tab });
    expect(search).toContain("tab=artifact%3Apanel+notes+%232.html");
    expect(readRoute(search).tab).toBe(tab);
  });

  it("keeps a page exclusive: view, then page, then a conversation", () => {
    expect(writeRoute({ view: "settings", page: "hazel", panel: true, tab: "home" })).toBe("?view=settings");
    expect(writeRoute({ page: "hazel" })).toBe("?page=hazel");
    expect(writeRoute({ view: "you", agent: "a", runtime: "r", session: "s" })).toBe("?view=you");
    expect(readRoute("?view=you")).toEqual({ view: "you" });
    // the administration console is its own browser page, not a client view
    expect(readRoute("?view=admin&section=access")).toEqual({});
  });

  it("reads the standalone console section and maps old admin links to /admin", () => {
    expect(adminSectionPath("overview")).toBe("/admin");
    expect(adminSectionPath("agents")).toBe("/admin?section=agents");
    expect(adminSectionPath("users")).toBe("/admin?section=users");
    expect(adminSectionPath("access")).toBe("/admin?section=access");
    expect(readAdminSection("")).toBe("overview");
    expect(readAdminSection("?section=people")).toBe("users");
    expect(readAdminSection("?section=roster")).toBe("agents");
    expect(readAdminSection("?section=interests")).toBe("access");
    expect(readAdminSection("?section=nope")).toBe("overview");
    expect(legacyAdminPath("?view=admin&section=users")).toBe("/admin?section=users");
    expect(legacyAdminPath("?view=admin")).toBe("/admin");
    expect(legacyAdminPath("?view=admin&section=roster")).toBe("/admin?section=agents");
    expect(legacyAdminPath("?view=roster")).toBe("/admin?section=agents");
    expect(legacyAdminPath("?view=people")).toBe("/admin?section=users");
    expect(legacyAdminPath("?view=agents&panel=1")).toBe("/admin?section=agents");
    expect(legacyAdminPath("?view=interests")).toBe("/admin?section=access");
    expect(legacyAdminPath("?view=a2a")).toBe("/admin?section=access");
    expect(legacyAdminPath("?view=settings")).toBeUndefined();
    expect(legacyAdminPath("?section=people")).toBeUndefined();
  });

  it("writes the narrow tree screen with the selected row, so focus and the rail keep it", () => {
    expect(writeRoute({ agent: "a", runtime: "r", screen: "tree" })).toBe("?agent=a&runtime=r&screen=tree");
    expect(writeRoute({ agent: "a", runtime: "r", session: "s", screen: "tree" })).toBe("?agent=a&runtime=r&session=s&screen=tree");
  });

  it("keeps the popout marker in the route of a window opened on its own", () => {
    const route = { agent: "a", runtime: "r", session: "s", panel: true, tab: "home", popout: true };
    const search = writeRoute(route);
    expect(search).toBe("?agent=a&runtime=r&session=s&panel=1&tab=home&popout=1");
    expect(readRoute(search)).toEqual(route);
    expect(readRoute("?popout=0")).toEqual({});
    expect(writeRoute({ view: "settings", popout: true })).toBe("?view=settings&popout=1");
  });

  it("ignores unknown, empty and repeated parameters", () => {
    expect(readRoute("?agent=&runtime=%20&foo=1&view=nope&panel=0&session=s&session=t")).toEqual({ session: "s" });
    expect(readRoute("")).toEqual({});
    expect(readRoute("agent=a")).toEqual({ agent: "a" });
  });

  it("compares equal routes regardless of how they were built", () => {
    expect(sameRoute(readRoute("?agent=a&runtime=r&session=s"), { agent: "a", runtime: "r", session: "s" })).toBe(true);
    expect(sameRoute(readRoute("?agent=a&runtime=r&session=s"), { agent: "a", runtime: "r", session: "t" })).toBe(false);
  });

  it("round-trips a note to self as ?note=<id>, exclusive with a conversation, page or view, and carries its panel", () => {
    expect(writeRoute({ note: "note_1" })).toBe("?note=note_1");
    expect(readRoute("?note=note_1")).toEqual({ note: "note_1" });
    expect(writeRoute({ note: "note_1", screen: "tree" })).toBe("?note=note_1&screen=tree");
    expect(readRoute("?note=note_1&screen=tree")).toEqual({ note: "note_1", screen: "tree" });
    expect(
      writeRoute({ note: "note_1", agent: "a", runtime: "r", session: "s", panel: true, tab: "attachment:att_1" }),
    ).toBe("?note=note_1&panel=1&tab=attachment%3Aatt_1");
    expect(readRoute("?note=note_1&panel=1&tab=home")).toEqual({ note: "note_1", panel: true, tab: "home" });
    expect(writeRoute({ note: "note_1", popout: true })).toBe("?note=note_1&popout=1");
  });

  it("carries a hub thread with the agent page it is read from, and not without that page", () => {
    const route = { page: "hazel", thread: "thr_1" };
    expect(writeRoute(route)).toBe("?page=hazel&thread=thr_1");
    expect(readRoute("?page=hazel&thread=thr_1")).toEqual(route);
    expect(readRoute("?thread=thr_1&page=hazel")).toEqual(route);
    expect(sameRoute(readRoute("?page=hazel&thread=thr_1"), route)).toBe(true);
    expect(sameRoute(readRoute("?page=hazel&thread=thr_2"), route)).toBe(false);
    // Without the page there is no agent context for the thread, so it is not written back.
    expect(writeRoute({ thread: "thr_1" })).toBe("");
    expect(writeRoute({ page: "hazel", thread: "thr_1", agent: "a", runtime: "r", session: "s" })).toBe("?page=hazel&thread=thr_1");
  });

  it("round-trips the signed-in person's own page as a view", () => {
    expect(writeRoute({ view: "you" })).toBe("?view=you");
    expect(readRoute("?view=you")).toEqual({ view: "you" });
    expect(writeRoute({ view: "you", agent: "a", runtime: "r", session: "s", panel: true })).toBe("?view=you");
    expect(writeRoute({ view: "you", popout: true })).toBe("?view=you&popout=1");
  });
});
