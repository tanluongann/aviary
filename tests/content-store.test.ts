// The content panel's local memory: descriptors, not documents. These pin the rules the panel relies
// on — a URL tab is known before the session is read, an artifact tab waits for the harness's copy,
// and the stored model is the open tabs + the selected tab (absent = home) + the durable closed ids.

import { describe, expect, it } from "vitest";
import { hydrateContent, readContentStore, storedSession, writeContentStore } from "../src/lib/contentStore";

const USER = "avery";
const key = `aviary.user.${USER}.content`;

describe("the content panel's local store", () => {
  it("round-trips the open panel, its tabs and the selected one", () => {
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [
              { id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" },
              { id: "artifact:a-1", title: "Fleet report", kind: "html" },
            ],
            activeId: "artifact:a-1",
            closed: ["artifact:a-gone"],
          },
        },
      },
      USER,
    );
    const store = readContentStore(USER);
    expect(store.open).toBe(true);
    expect(store.version).toBe(5);
    expect(store.sessions.s1.tabs).toHaveLength(2);
    expect(store.sessions.s1.activeId).toBe("artifact:a-1");
    expect(store.sessions.s1.closed).toEqual(["artifact:a-gone"]);
    expect(JSON.parse(window.localStorage.getItem(key) ?? "{}").sessions.s1).toEqual({
      tabs: [
        { id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" },
        { id: "artifact:a-1", title: "Fleet report", kind: "html" },
      ],
      activeId: "artifact:a-1",
      closed: ["artifact:a-gone"],
    });
  });

  it("keeps the PDF and video tab kinds in descriptors", () => {
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [
              { id: "attachment:pdf-1", title: "report.pdf", kind: "pdf" },
              { id: "attachment:clip-1", title: "walkthrough.mp4", kind: "video" },
            ],
            closed: [],
          },
        },
      },
      USER,
    );
    expect(readContentStore(USER).sessions.s1.tabs).toEqual([
      { id: "attachment:pdf-1", title: "report.pdf", kind: "pdf" },
      { id: "attachment:clip-1", title: "walkthrough.mp4", kind: "video" },
    ]);
  });

  it("stores home as the absence of a selected tab", () => {
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" }],
            closed: [],
          },
        },
      },
      USER,
    );
    const store = readContentStore(USER);
    expect(store.sessions.s1.activeId).toBeUndefined();
    expect(hydrateContent(store).s1.activeId).toBeUndefined();
    expect(hydrateContent(store).s1.tabs).toHaveLength(1);
  });

  it("stores the closed ids, filters them out of the hydrate and keeps them across writes", () => {
    const closedId = "url:https://closed.example.com/";
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [{ id: closedId, title: "closed.example.com", kind: "url" }],
            closed: [closedId],
          },
        },
      },
      USER,
    );
    const store = readContentStore(USER);
    expect(store.sessions.s1.closed).toEqual([closedId]);
    // a closed descriptor never comes back as an open tab
    expect(store.sessions.s1.tabs).toEqual([]);
    const state = hydrateContent(store).s1;
    expect(state.tabs).toEqual([]);
    expect(state.closed).toEqual([closedId]);
    expect(storedSession(state)).toEqual({ tabs: [], closed: [closedId] });
    writeContentStore(store, USER);
    expect(JSON.parse(window.localStorage.getItem(key) ?? "{}").sessions.s1).toEqual({ tabs: [], closed: [closedId] });
  });

  it("hydrates a URL tab at once, but leaves an artifact's tab for the transcript", () => {
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [
              { id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" },
              { id: "artifact:a-1", title: "Fleet report", kind: "html" },
            ],
            activeId: "artifact:a-1",
            closed: [],
          },
        },
      },
      USER,
    );
    const state = hydrateContent(readContentStore(USER)).s1;
    // only the URL can be rebuilt without the session; the artifact's html belongs to the harness
    expect(state.tabs.map((tab) => tab.id)).toEqual(["url:https://grafana.example.com/"]);
    expect(state.activeId).toBeUndefined();
  });

  it("keeps a URL tab selected when that is what was selected", () => {
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana.example.com", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
            closed: [],
          },
        },
      },
      USER,
    );
    expect(hydrateContent(readContentStore(USER)).s1.activeId).toBe("url:https://grafana.example.com/");
  });

  it("stores a descriptor, never the document's html", () => {
    const stored = storedSession({
      tabs: [{ id: "artifact:a-1", title: "Fleet report", kind: "html", html: "<p>secret payload</p>" }],
      activeId: "artifact:a-1",
      closed: [],
    });
    expect(stored).toEqual({
      tabs: [{ id: "artifact:a-1", title: "Fleet report", kind: "html" }],
      activeId: "artifact:a-1",
      closed: [],
    });
    writeContentStore({ open: true, sessions: { s1: stored } }, USER);
    expect(window.localStorage.getItem(key)).not.toContain("secret payload");
  });

  it("treats a malformed or foreign value as nothing saved", () => {
    window.localStorage.setItem(key, "{ not json");
    expect(readContentStore(USER)).toEqual({ version: 5, open: false, sessions: {} });
    window.localStorage.setItem(key, JSON.stringify({ open: true, sessions: { s1: [1, 2, 3] } }));
    expect(readContentStore(USER)).toEqual({ version: 5, open: true, sessions: {} });
    expect(readContentStore("someone-else")).toEqual({ version: 5, open: false, sessions: {} });
  });

  it("migrates a v2 store: dismissed artifacts drop out of the list and home clears the selection", () => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 2,
        open: true,
        sessions: {
          s1: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
            dismissed: ["a-1"],
            home: true,
          },
        },
      }),
    );
    const store = readContentStore(USER);
    expect(store.version).toBe(5);
    expect(store.sessions.s1.activeId).toBeUndefined();
    expect(store.sessions.s1.tabs.map((tab) => tab.id)).toEqual(["url:https://grafana.example.com/"]);
    expect(store.sessions.s1.closed).toEqual(["artifact:a-1"]);
    // dismissed a closed descriptor that was still in tabs
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 2,
        open: false,
        sessions: {
          s1: {
            tabs: [
              { id: "artifact:a-1", title: "one", kind: "html" },
              { id: "artifact:a-2", title: "two", kind: "html" },
            ],
            activeId: "artifact:a-1",
            dismissed: ["a-1"],
            home: false,
          },
        },
      }),
    );
    const cleaned = readContentStore(USER);
    expect(cleaned.sessions.s1.activeId).toBeUndefined();
    expect(cleaned.sessions.s1.tabs.map((tab) => tab.id)).toEqual(["artifact:a-2"]);
    expect(cleaned.sessions.s1.closed).toEqual(["artifact:a-1"]);
  });

  it("keeps a v3 store's closed list as durable tombstones", () => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 3,
        open: true,
        sessions: {
          s1: {
            tabs: [
              { id: "artifact:a-1", title: "one", kind: "html" },
              { id: "url:https://grafana.example.com/", title: "grafana", kind: "url" },
            ],
            activeId: "artifact:a-1",
            closed: ["artifact:a-1"],
          },
        },
      }),
    );
    const store = readContentStore(USER);
    expect(store.version).toBe(5);
    expect(store.sessions.s1.tabs.map((tab) => tab.id)).toEqual(["url:https://grafana.example.com/"]);
    expect(store.sessions.s1.activeId).toBeUndefined();
    expect(store.sessions.s1.closed).toEqual(["artifact:a-1"]);
    writeContentStore(store, USER);
    expect(JSON.parse(window.localStorage.getItem(key) ?? "{}").sessions.s1).toEqual({
      tabs: [{ id: "url:https://grafana.example.com/", title: "grafana", kind: "url" }],
      closed: ["artifact:a-1"],
    });
  });

  it("migrates a v4 snapshot without a closed list", () => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        version: 4,
        open: true,
        sessions: {
          s1: {
            tabs: [{ id: "url:https://grafana.example.com/", title: "grafana", kind: "url" }],
            activeId: "url:https://grafana.example.com/",
          },
        },
      }),
    );
    const store = readContentStore(USER);
    expect(store.version).toBe(5);
    expect(store.sessions.s1.activeId).toBe("url:https://grafana.example.com/");
    expect(store.sessions.s1.closed).toEqual([]);
  });

  it("collapses legacy auto-added artifact tabs to the selected one", () => {
    window.localStorage.setItem(
      key,
      JSON.stringify({
        open: true,
        sessions: {
          s1: {
            tabs: [
              { id: "url:https://grafana.example.com/", title: "grafana", kind: "url" },
              { id: "artifact:a-1", title: "one", kind: "html" },
              { id: "artifact:a-2", title: "two", kind: "html" },
              { id: "attachment:at-1", title: "file", kind: "file" },
            ],
            activeId: "artifact:a-2",
            dismissed: [],
            home: false,
          },
        },
      }),
    );
    const store = readContentStore(USER);
    expect(store.version).toBe(5);
    expect(store.sessions.s1.tabs.map((tab) => tab.id)).toEqual([
      "url:https://grafana.example.com/",
      "artifact:a-2",
      "attachment:at-1",
    ]);
    expect(store.sessions.s1.closed).toEqual([]);
    writeContentStore(store, USER);
    expect(JSON.parse(window.localStorage.getItem(key) ?? "{}").version).toBe(5);
  });

  it("keeps every saved tab once the store is version 2 or newer", () => {
    writeContentStore(
      {
        open: true,
        sessions: {
          s1: {
            tabs: [
              { id: "artifact:a-1", title: "one", kind: "html" },
              { id: "artifact:a-2", title: "two", kind: "html" },
            ],
            activeId: "artifact:a-2",
            closed: [],
          },
        },
      },
      USER,
    );
    expect(readContentStore(USER).sessions.s1.tabs.map((tab) => tab.id)).toEqual(["artifact:a-1", "artifact:a-2"]);
  });
});
