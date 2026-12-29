// The content panel's model is pure: what a harness already sends becomes a tab, and the tab
// bookkeeping (open, activate, close, merge) has one implementation. These tests pin the rules that
// the panel and App both rely on — especially that a poll cannot take a closed artifact back.

import { describe, expect, it } from "vitest";
import type { Artifact, Attachment, SessionItem } from "../src/types";
import {
  ARTIFACT_TEXT_MAX,
  EMPTY_CONTENT,
  INLINE_SANDBOX,
  SITE_SANDBOX,
  activateTab,
  addTabQuietly,
  artifactBridgeScript,
  artifactSendFrom,
  artifactTabId,
  attachmentTabId,
  closeTab,
  closeTabs,
  contentThemeCss,
  fileKind,
  hasArtifactInput,
  mergeArtifacts,
  normalizeUrl,
  openTab,
  restoreTabs,
  sandboxFor,
  tabFromArtifact,
  tabFromAttachment,
  tabFromRouteId,
  tabFromUrl,
  withArtifactBridge,
  withContentTheme,
} from "../src/lib/content";

const htmlArtifact: Artifact = {
  id: "a-1",
  kind: "html",
  title: "Alert mix",
  html: "<p>DiskSpaceLow 3</p>",
};

const urlArtifact: Artifact = {
  id: "a-2",
  kind: "url",
  title: "Grafana",
  url: "https://grafana.example.com/d/fleet",
};

const attachment = (over: Partial<Attachment>): Attachment => ({
  id: "at-1",
  kind: "file",
  url: "/attachments/s/at-1",
  ...over,
});


describe("The theme handed to a sandboxed document", () => {
  it("namespaces the standard tokens and sets the scheme", () => {
    const css = contentThemeCss("light", { "--surface-0": "#f8f8f8", "--text": "#171717" });
    expect(css).toContain("color-scheme:light");
    expect(css).toContain("--aviary-surface-0:#f8f8f8");
    expect(css).toContain("--aviary-text:#171717");
    // the raw token names are not exposed to the document
    expect(css).not.toContain("--surface-0:");
  });

  it("publishes the one border token under the document contract's line names", () => {
    // 2026-12-10: the window has one edge token; documents were told `--aviary-line`, so the published
    // name stays, without exposing a second `--aviary-border` spelling
    const css = contentThemeCss("dark", { "--border": "the-edge", "--border-strong": "the-focus-edge" });
    expect(css).toContain("--aviary-line:the-edge");
    expect(css).toContain("--aviary-line-strong:the-focus-edge");
    expect(css).not.toContain("--aviary-border");
  });

  it("puts the style before the artifact's own head, so its CSS can use the variables", () => {
    const html = withContentTheme("<!doctype html><html><head><title>t</title></head><body>hi</body></html>", ":root{}");
    expect(html).toContain("<head><style data-aviary-theme>:root{}</style>");
    expect(html.indexOf("data-aviary-theme")).toBeLessThan(html.indexOf("<title>"));
    expect(html).toContain("hi");
  });

  it("puts the style before a fragment that has no head", () => {
    expect(withContentTheme("<p>hi</p>", ":root{}").startsWith("<style data-aviary-theme>")).toBe(true);
  });
});

describe("Artifacts become tabs — the canonical push channel", () => {
  it("turns inline html into an html tab", () => {
    const tab = tabFromArtifact(htmlArtifact);
    expect(tab).toMatchObject({ id: artifactTabId("a-1"), kind: "html", title: "Alert mix", html: htmlArtifact.html });
  });

  it("turns an absolute url into a url tab", () => {
    const tab = tabFromArtifact(urlArtifact);
    expect(tab).toMatchObject({ id: artifactTabId("a-2"), kind: "url", title: "Grafana", url: urlArtifact.url });
  });

  it("opens a lazily served html artifact through the bridge's artifact route", () => {
    const tab = tabFromArtifact({
      ...htmlArtifact,
      html: undefined,
      url: "/api/sessions/s1/artifacts/a-1?agent=fennel",
    });
    expect(tab).toMatchObject({
      id: artifactTabId("a-1"),
      kind: "html",
      url: "/api/sessions/s1/artifacts/a-1?agent=fennel",
    });
    expect(tab?.html).toBeUndefined();
  });

  it("refuses a relative url rather than sending the frame at the SPA shell", () => {
    expect(tabFromArtifact({ ...urlArtifact, url: "/dashboards/fleet" })).toBeUndefined();
    expect(tabFromArtifact({ ...urlArtifact, url: "javascript:alert(1)" })).toBeUndefined();
  });

  it("refuses an empty html payload", () => {
    expect(tabFromArtifact({ ...htmlArtifact, html: "" })).toBeUndefined();
  });
});

describe("Attachments become tabs — pictures, payloads and readable files", () => {
  it("opens a ui payload as html", () => {
    const tab = tabFromAttachment(attachment({ kind: "ui", url: "", html: "<p>inline</p>", title: "payload" }));
    expect(tab).toMatchObject({ kind: "html", title: "payload", html: "<p>inline</p>" });
  });

  it("opens a picture as an image", () => {
    const tab = tabFromAttachment(attachment({ kind: "image", mime: "image/png", alt: "df output" }));
    expect(tab).toMatchObject({ kind: "image", url: "/attachments/s/at-1", alt: "df output" });
  });

  it("recognises Markdown, HTML and plain text by MIME or by name", () => {
    expect(tabFromAttachment(attachment({ mime: "text/markdown", title: "notes.md" }))?.kind).toBe("markdown");
    expect(tabFromAttachment(attachment({ mime: "", title: "report.html" }))?.kind).toBe("html");
    expect(tabFromAttachment(attachment({ mime: "text/plain", title: "out.log" }))?.kind).toBe("text");
    expect(tabFromAttachment(attachment({ mime: "application/pdf", title: "report.pdf" }))?.kind).toBe("pdf");
  });

  it("opens a clip, an audio file and a PDF as their own kinds", () => {
    expect(tabFromAttachment(attachment({ kind: "video", mime: "video/mp4", title: "walkthrough.mp4" }))).toMatchObject({
      kind: "video",
      title: "walkthrough.mp4",
      url: "/attachments/s/at-1",
    });
    expect(tabFromAttachment(attachment({ mime: "application/pdf", title: "report.pdf" }))).toMatchObject({
      kind: "pdf",
      title: "report.pdf",
    });
    expect(tabFromAttachment(attachment({ kind: "audio", mime: "audio/ogg", title: "song.ogg" }))).toMatchObject({
      kind: "audio",
      title: "song.ogg",
      url: "/attachments/s/at-1",
    });
  });

  it("classifies files from the MIME first, the name second", () => {
    expect(fileKind("image/svg+xml")).toBe("image");
    expect(fileKind("", "chart.svg")).toBe("image");
    expect(fileKind("text/html")).toBe("html");
    expect(fileKind("text/markdown")).toBe("markdown");
    expect(fileKind("application/json")).toBe("text");
    expect(fileKind("application/pdf", "x.pdf")).toBe("pdf");
    expect(fileKind("", "report.PDF")).toBe("pdf");
    expect(fileKind("video/mp4", "walkthrough.mp4")).toBe("video");
    expect(fileKind("application/octet-stream", "clip.webm")).toBe("video");
    expect(fileKind("audio/mpeg", "song.mp3")).toBe("audio");
    expect(fileKind("audio/webm;codecs=opus", "voice.webm")).toBe("audio");
    expect(fileKind("", "track.flac")).toBe("audio");
    expect(fileKind("application/octet-stream", "song.m4a")).toBe("audio");
  });
});

describe("A tab named by the URL", () => {
  const session = {
    artifacts: [htmlArtifact],
    items: [
      {
        id: "i-1",
        role: "user" as const,
        text: "",
        at: "2026-12-11T00:00:00Z",
        attachments: [attachment({ id: "at-9", mime: "text/markdown", title: "notes.md" })],
      } satisfies SessionItem,
    ],
  };

  it("rebuilds a URL tab from its id alone", () => {
    const tab = tabFromUrl("grafana.example.com");
    expect(tab).toBeDefined();
    expect(tabFromRouteId(tab!.id)?.url).toBe(tab!.url);
  });

  it("rebuilds an artifact tab from the session's own data", () => {
    expect(tabFromRouteId(artifactTabId("a-1"), session)).toMatchObject({ id: artifactTabId("a-1"), kind: "html" });
    expect(tabFromRouteId(artifactTabId("gone"), session)).toBeUndefined();
  });

  it("rebuilds an attachment tab from the transcript", () => {
    expect(tabFromRouteId(attachmentTabId("at-9"), session)).toMatchObject({ id: attachmentTabId("at-9"), kind: "markdown" });
  });

  it("returns nothing until the session has been read", () => {
    expect(tabFromRouteId(artifactTabId("a-1"))).toBeUndefined();
  });
});

describe("A URL typed or clicked — only http(s) survives", () => {
  it("adds https to a scheme-less host and keeps a port", () => {
    expect(normalizeUrl("example.com/a")).toBe("https://example.com/a");
    expect(normalizeUrl("localhost:4173")).toBe("https://localhost:4173/");
    expect(normalizeUrl("http://example.com/x")).toBe("http://example.com/x");
    expect(normalizeUrl("//example.com/x")).toBe("https://example.com/x");
  });

  it("refuses a scheme that is not a web page", () => {
    expect(normalizeUrl("javascript:alert(1)")).toBeUndefined();
    expect(normalizeUrl("data:text/html,<script>alert(1)</script>")).toBeUndefined();
    expect(normalizeUrl("mailto:someone@example.com")).toBeUndefined();
    expect(normalizeUrl("   ")).toBeUndefined();
  });

  it("names the tab by its host", () => {
    expect(tabFromUrl("https://grafana.example.com/d/fleet")).toMatchObject({
      kind: "url",
      title: "grafana.example.com",
    });
  });
});

describe("Sandbox policy — scripts run, the window's origin stays out of reach", () => {
  it("gives inline payloads scripts but no same-origin", () => {
    expect(INLINE_SANDBOX).toBe("allow-scripts");
    expect(INLINE_SANDBOX).not.toContain("allow-same-origin");
  });

  it("lets an external site run its own scripts and forms", () => {
    expect(SITE_SANDBOX).toContain("allow-scripts");
    expect(SITE_SANDBOX).toContain("allow-same-origin");
    expect(sandboxFor("https://grafana.example.com/d/fleet")).toBe(SITE_SANDBOX);
  });

  it("never grants same-origin to a URL on the window's own origin", () => {
    expect(sandboxFor(`${window.location.origin}/api/attachments/x`)).toBe(INLINE_SANDBOX);
    expect(sandboxFor("/api/attachments/x")).toBe(INLINE_SANDBOX);
  });
});

describe("Tab bookkeeping — open, activate, close, merge", () => {
  it("opens a tab, activates it, and closing records it as closed", () => {
    const tab = tabFromArtifact(htmlArtifact)!;
    const closed = closeTab({ ...EMPTY_CONTENT, tabs: [tab], activeId: tab.id }, tab.id);
    expect(closed.tabs).toEqual([]);
    expect(closed.activeId).toBeUndefined();
    expect(closed.closed).toEqual([tab.id]);
    const reopened = openTab(closed, tab);
    expect(reopened.activeId).toBe(tab.id);
    expect(reopened.tabs.map((current) => current.id)).toEqual([tab.id]);
    expect(reopened.closed).toEqual([]);
  });

  it("activates only a tab that exists", () => {
    const state = openTab(EMPTY_CONTENT, tabFromArtifact(htmlArtifact)!);
    expect(activateTab(state, "nope")).toBe(state);
    expect(activateTab(state, artifactTabId("a-1"))).toBe(state);
  });

  it("closes the active tab onto its neighbour, else home, and remembers both closed", () => {
    const first = tabFromArtifact(htmlArtifact)!;
    const second = tabFromArtifact(urlArtifact)!;
    const state = [first, second].reduce(openTab, EMPTY_CONTENT);
    expect(state.activeId).toBe(second.id);
    const next = closeTab(state, second.id);
    expect(next.tabs.map((tab) => tab.id)).toEqual([first.id]);
    expect(next.activeId).toBe(first.id);
    expect(next.closed).toEqual([second.id]);
    const last = closeTab(next, first.id);
    expect(last.tabs).toEqual([]);
    expect(last.activeId).toBeUndefined();
    expect(last.closed).toEqual([second.id, first.id]);
  });

  it("closes several tabs in one action, keeping the neighbour or home selected", () => {
    const first = tabFromArtifact(htmlArtifact)!;
    const second = tabFromArtifact(urlArtifact)!;
    const third = tabFromUrl("https://example.com")!;
    const state = [first, second, third].reduce(openTab, EMPTY_CONTENT);
    expect(state.activeId).toBe(third.id);
    const kept = closeTabs(state, [third.id, second.id]);
    expect(kept.tabs.map((tab) => tab.id)).toEqual([first.id]);
    expect(kept.activeId).toBe(first.id);
    expect(kept.closed).toEqual([third.id, second.id]);
    const none = closeTabs(state, [first.id, second.id, third.id]);
    expect(none.tabs).toEqual([]);
    expect(none.activeId).toBeUndefined();
    expect(none.closed).toEqual([first.id, second.id, third.id]);
  });

  it("leaves a manual artifact as a home card until the human opens it", () => {
    const state = openTab(EMPTY_CONTENT, tabFromArtifact(urlArtifact)!);
    const merged = mergeArtifacts(state, [htmlArtifact, urlArtifact]);
    expect(merged).toBe(state);
    expect(merged.tabs.map((tab) => tab.id)).toEqual([artifactTabId("a-2")]);
    expect(mergeArtifacts(EMPTY_CONTENT, [urlArtifact, htmlArtifact])).toBe(EMPTY_CONTENT);

    // an explicit click still opens the manual artifact
    const opened = openTab(state, tabFromArtifact(htmlArtifact)!);
    expect(opened.tabs.map((tab) => tab.id)).toEqual([artifactTabId("a-2"), artifactTabId("a-1")]);
  });

  it("updates an already-open artifact in place without stealing the selected tab", () => {
    const htmlTab = tabFromArtifact(htmlArtifact)!;
    const urlTab = tabFromArtifact(urlArtifact)!;
    const state = { tabs: [htmlTab, urlTab], activeId: urlTab.id, closed: [] };
    expect(mergeArtifacts(state, [htmlArtifact, urlArtifact])).toBe(state);

    const updated = mergeArtifacts(state, [{ ...htmlArtifact, html: "<p>changed</p>" }]);
    expect(updated.tabs.find((tab) => tab.id === artifactTabId("a-1"))?.html).toBe("<p>changed</p>");
    expect(updated.activeId).toBe(artifactTabId("a-2"));
  });

  it("never re-adds an artifact the human closed", () => {
    const state = closeTab(openTab(EMPTY_CONTENT, tabFromArtifact(htmlArtifact)!), artifactTabId("a-1"));
    expect(state.closed).toEqual([artifactTabId("a-1")]);
    expect(mergeArtifacts(state, [htmlArtifact])).toBe(state);
    expect(restoreTabs(state, [tabFromArtifact(htmlArtifact)!])).toBe(state);
  });

  it("restores saved tabs without selecting one and refreshes changed copies", () => {
    const htmlTab = tabFromArtifact(htmlArtifact)!;
    const urlTab = tabFromArtifact(urlArtifact)!;
    const restored = restoreTabs(EMPTY_CONTENT, [htmlTab, urlTab]);
    expect(restored.tabs.map((tab) => tab.id)).toEqual([htmlTab.id, urlTab.id]);
    expect(restored.activeId).toBeUndefined();
    const refreshed = restoreTabs(restored, [{ ...htmlTab, html: "<p>changed</p>" }]);
    expect(refreshed.tabs[0].html).toBe("<p>changed</p>");
    expect(refreshed.activeId).toBeUndefined();
  });

  it("restore and auto-add skip a closed tab; only an explicit open clears the mark", () => {
    const htmlTab = tabFromArtifact(htmlArtifact)!;
    const urlTab = tabFromUrl("https://grafana.example.com")!;
    const closed = closeTab(openTab(EMPTY_CONTENT, htmlTab), htmlTab.id);
    expect(restoreTabs(closed, [htmlTab, urlTab]).tabs.map((tab) => tab.id)).toEqual([urlTab.id]);
    expect(addTabQuietly(closed, htmlTab)).toBe(closed);
    const reopened = openTab(closed, htmlTab);
    expect(reopened.tabs.map((current) => current.id)).toEqual([htmlTab.id]);
    expect(reopened.closed).toEqual([]);
  });

  it("does not change the selection when a poll refreshes an open tab", () => {
    const htmlTab = tabFromArtifact(htmlArtifact)!;
    const urlTab = tabFromArtifact(urlArtifact)!;
    const state = { tabs: [htmlTab, urlTab], closed: [] };
    const updated = mergeArtifacts(state, [{ ...htmlArtifact, html: "<p>changed</p>" }]);
    expect(updated.activeId).toBeUndefined();
    expect(updated.tabs.find((tab) => tab.id === htmlTab.id)?.html).toBe("<p>changed</p>");
  });

  it("returns the same state when a poll repeats what is already open", () => {
    const state = [tabFromArtifact(htmlArtifact)!, tabFromArtifact(urlArtifact)!].reduce(openTab, EMPTY_CONTENT);
    expect(mergeArtifacts(state, [htmlArtifact, urlArtifact])).toBe(state);
  });
});

describe("Attachment ids are their own namespace", () => {
  it("does not confuse an attachment with an artifact of the same id", () => {
    expect(attachmentTabId("same")).toBe("attachment:same");
    expect(artifactTabId("same")).toBe("artifact:same");
  });
});

describe("The artifact's line back", () => {
  it("only counts an explicit input marker, with its attributes either way", () => {
    expect(hasArtifactInput('<meta name="aviary-input" content="1">')).toBe(true);
    expect(hasArtifactInput("<meta content='1' name='aviary-input'>")).toBe(true);
    expect(hasArtifactInput('<META NAME="AVIARY-INPUT" CONTENT="1">')).toBe(true);
    expect(hasArtifactInput('<meta name="aviary-input" content="0">')).toBe(false);
    expect(hasArtifactInput('<meta name="other" content="1">')).toBe(false);
    expect(hasArtifactInput("<p>hello</p>")).toBe(false);
  });

  it("accepts one trimmed text line and refuses everything else", () => {
    expect(artifactSendFrom({ aviary: 1, type: "send", text: "  MOVE: attack  " })).toBe("MOVE: attack");
    expect(artifactSendFrom({ aviary: 1, type: "send", text: "" })).toBeUndefined();
    expect(artifactSendFrom({ aviary: 1, type: "send", text: "   " })).toBeUndefined();
    expect(artifactSendFrom({ aviary: 1, type: "send", text: 42 })).toBeUndefined();
    expect(artifactSendFrom({ aviary: 1, type: "send", text: "x".repeat(ARTIFACT_TEXT_MAX + 1) })).toBeUndefined();
    expect(artifactSendFrom({ aviary: 2, type: "send", text: "hi" })).toBeUndefined();
    expect(artifactSendFrom({ aviary: 1, type: "turn", text: "hi" })).toBeUndefined();
    expect(artifactSendFrom(null)).toBeUndefined();
    expect(artifactSendFrom(["hi"])).toBeUndefined();
  });

  it("injects the helper before the document's own head, exactly once from one call", () => {
    const html = withArtifactBridge("<!doctype html><html><head><title>t</title></head><body><script>aviaryContent.send('x')</script></body></html>");
    expect(html).toContain("data-aviary-bridge");
    expect(html).toContain("aviaryContent");
    expect(html).toContain("parent.postMessage");
    expect(html.indexOf("data-aviary-bridge")).toBeLessThan(html.indexOf("<title>"));
    expect(html.split("data-aviary-bridge")).toHaveLength(2);
  });

  it("prepends the helper to a fragment with no head", () => {
    expect(withArtifactBridge("<p>hi</p>").startsWith(artifactBridgeScript())).toBe(true);
  });
});
