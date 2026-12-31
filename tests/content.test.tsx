// The content panel, from the model's point of view and from the app's: a pushed payload becomes a
// tab, a website gets a sandbox of its own, a message link opens beside the conversation, and on a
// phone the same panel is a sheet the back gesture closes.

import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { ContentPanel } from "../src/components/ContentPanel";
import { Markdown } from "../src/components/Markdown";
import { SITE_SANDBOX, tabFromArtifact, tabFromAttachment, tabFromUrl } from "../src/lib/content";
import { PANEL_MAX, panelMaxWidth } from "../src/lib/useAppearance";
import { writeContentStore } from "../src/lib/contentStore";
import { readKey } from "../src/lib/unread";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents, fixtureNow, fixtureSessions, pushedArtifacts } from "./fixtures/canonical";
import { setViewport } from "./setup";
import type { Artifact } from "../src/types";

const html = tabFromArtifact(pushedArtifacts.html)!;
const url = tabFromArtifact(pushedArtifacts.url)!;

const panelProps = () => ({
  title: "the thread",
  docked: true,
  width: 420,
  onActivate: vi.fn(),
  onCloseTab: vi.fn(),
  onOpen: vi.fn(),
  onClose: vi.fn(),
  onResize: vi.fn(),
});

const showPanel = (over: Partial<Parameters<typeof ContentPanel>[0]> = {}) =>
  render(<ContentPanel tabs={[html, url]} activeId={html.id} {...panelProps()} {...over} />);

const projections = () =>
  new FakeConnector(undefined, undefined, 0, undefined, { projections: true });

afterEach(() => vi.unstubAllGlobals());

const openCoral = async (connector = projections()) => {
  render(<App connector={connector} now={fixtureNow} />);
  await screen.findByRole("navigation", { name: "agents" });
  await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
  await userEvent.click(await screen.findByTestId("session-sess-main"));
  // Artifacts are cards on the home tab until opened; open both from there, then close the panel so
  // each test starts from the old "tabs remembered, panel closed" shape.
  await userEvent.click(await screen.findByTestId("content-toggle"));
  await userEvent.click(await screen.findByRole("button", { name: "open Grafana — metrics" }));
  await userEvent.click(screen.getByTestId("content-tab-home"));
  await userEvent.click(await screen.findByRole("button", { name: "open Alert mix, last 7 days" }));
  await userEvent.click(screen.queryByTestId("content-close") ?? screen.getByTestId("content-toggle"));
  await waitFor(() => expect(screen.getByTestId("content-toggle")).toHaveAttribute("aria-label", "open content (2 tabs)"));
  // the phone sheet deliberately ignores an open within 400 ms of its X (one gesture, one close)
  await new Promise((resolve) => setTimeout(resolve, 450));
};

describe("ContentPanel — a document surface with tabs", () => {
  it("leaves the docked header without its own close button", () => {
    showPanel();
    expect(screen.queryByTestId("content-close")).toBeNull();
  });

  it("renders a pushed html payload in a sandbox with scripts, no same-origin", () => {
    showPanel();
    const panel = screen.getByTestId("content-panel");
    const frame = within(within(panel).getByRole("tabpanel")).getByTitle("Alert mix, last 7 days");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    const srcdoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("DiskSpaceLow 3");
    expect(srcdoc).toContain("data-aviary-theme");
    expect(srcdoc).toContain("color-scheme:dark");
    // only the active document is mounted; the URL tab is a strip label, not a hidden frame
    expect(within(within(panel).getByRole("tabpanel")).queryByTitle("Grafana — metrics")).toBeNull();
  });

  it("embeds a website with scripts and its own origin, and keeps a way out", async () => {
    const onActivate = vi.fn();
    showPanel({ activeId: url.id, onActivate });
    const frame = within(screen.getByRole("tabpanel")).getByTitle("Grafana — metrics");
    expect(frame).toHaveAttribute("sandbox", SITE_SANDBOX);
    expect(frame).toHaveAttribute("src", "https://grafana.example.com/d/fleet");
    expect(screen.getByRole("link", { name: /open in browser/i })).toHaveAttribute(
      "href",
      "https://grafana.example.com/d/fleet",
    );
    const htmlTab = screen.getByRole("tab", { name: /Alert mix/ });
    await userEvent.click(htmlTab);
    expect(onActivate).toHaveBeenCalledWith(html.id);
  });

  it("closes a tab and moves through the strip with the arrow keys", async () => {
    const onCloseTab = vi.fn();
    const onActivate = vi.fn();
    showPanel({ onCloseTab, onActivate });
    await userEvent.click(screen.getByTestId(`content-tab-close-${html.id}`));
    expect(onCloseTab).toHaveBeenCalledWith(html.id);

    const active = screen.getByRole("tab", { name: /Alert mix/ });
    active.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(onActivate).toHaveBeenCalledWith(url.id);
  });

  it("middle-clicks a document closed", () => {
    const onCloseTab = vi.fn();
    showPanel({ onCloseTab });
    const tab = screen.getByRole("tab", { name: /Alert mix/ });
    fireEvent(tab, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 1 }));
    expect(onCloseTab).toHaveBeenCalledWith(html.id);
    fireEvent(tab, new MouseEvent("auxclick", { bubbles: true, cancelable: true, button: 0 }));
    expect(onCloseTab).toHaveBeenCalledTimes(1);
  });

  it("hands focus to the neighbour when the active tab closes", async () => {
    function Harness() {
      const [state, setState] = useState({ tabs: [html, url], activeId: html.id });
      return (
        <ContentPanel
          tabs={state.tabs}
          activeId={state.activeId}
          {...panelProps()}
          onCloseTab={(id) => {
            const index = state.tabs.findIndex((tab) => tab.id === id);
            const tabs = state.tabs.filter((tab) => tab.id !== id);
            setState({
              tabs,
              activeId: state.activeId === id ? (tabs[index] ?? tabs[index - 1])?.id : state.activeId,
            });
          }}
        />
      );
    }
    render(<Harness />);
    await userEvent.click(screen.getByTestId(`content-tab-close-${html.id}`));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("tab", { name: /Grafana/ })));
  });

  it("offers close, close other tabs and close all tabs on a tab's context menu", async () => {
    const onCloseTab = vi.fn();
    const onCloseTabs = vi.fn();
    showPanel({ onCloseTab, onCloseTabs });
    const tab = () => screen.getByRole("tab", { name: /Alert mix/ });

    fireEvent.contextMenu(tab());
    expect(screen.getByTestId("content-tab-menu-close")).toHaveTextContent("Close");
    await userEvent.click(screen.getByTestId("content-tab-menu-close-others"));
    expect(onCloseTabs).toHaveBeenCalledWith([url.id]);

    fireEvent.contextMenu(tab());
    await userEvent.click(screen.getByTestId("content-tab-menu-close-all"));
    expect(onCloseTabs).toHaveBeenLastCalledWith([html.id, url.id]);

    fireEvent.contextMenu(tab());
    await userEvent.click(screen.getByTestId("content-tab-menu-close"));
    expect(onCloseTab).toHaveBeenCalledWith(html.id);
  });

  it("falls back to closing tabs one by one when no batch close is provided", async () => {
    const onCloseTab = vi.fn();
    showPanel({ onCloseTab });
    fireEvent.contextMenu(screen.getByRole("tab", { name: /Alert mix/ }));
    await userEvent.click(screen.getByTestId("content-tab-menu-close-all"));
    expect(onCloseTab).toHaveBeenCalledWith(html.id);
    expect(onCloseTab).toHaveBeenCalledWith(url.id);
  });

  it("Escape leaves the URL field instead of closing the panel", async () => {
    const onClose = vi.fn();
    render(<ContentPanel tabs={[html]} activeId={html.id} {...panelProps()} docked={false} onClose={onClose} />);
    await userEvent.click(screen.getByTestId("content-url-open"));
    const input = screen.getByLabelText("content URL");
    await userEvent.type(input, "example.com{Escape}");
    expect(screen.queryByLabelText("content URL")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    // the + gets focus back, so a second Escape closes the sheet
    expect(document.activeElement).toBe(screen.getByTestId("content-url-open"));
    await userEvent.click(screen.getByTestId("content-url-open"));
    await userEvent.type(screen.getByLabelText("content URL"), "{Escape}");
    expect(document.activeElement).toBe(screen.getByTestId("content-url-open"));
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("draws standard tab pills: 16 px glyphs, a 14 px title and the active pill", () => {
    showPanel();
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) expect(tab.querySelector("svg")).toHaveAttribute("width", "16");
    expect(tabs[0].querySelector(".content-tab-label")).toHaveTextContent("Alert mix");
    expect(tabs[0].closest(".content-tab")).toHaveClass("is-active");
    expect(tabs[1].closest(".content-tab")).not.toHaveClass("is-active");
  });

  it("opens a typed URL and refuses a scheme that is not a web page", async () => {
    const onOpen = vi.fn();
    showPanel({ onOpen });
    await userEvent.click(screen.getByTestId("content-url-open"));
    const input = screen.getByLabelText("content URL");
    await userEvent.type(input, "example.com");
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "url", url: "https://example.com/" }));

    await userEvent.click(screen.getByTestId("content-url-open"));
    await userEvent.type(screen.getByLabelText("content URL"), "javascript:alert(1)");
    await userEvent.click(screen.getByRole("button", { name: "open" }));
    expect(screen.getByRole("alert")).toHaveTextContent("only http(s) URLs");
    expect(onOpen).toHaveBeenCalledTimes(1);
  });

  it("says what to do when it has no documents", () => {
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} />);
    expect(screen.getByText(/nothing open/i)).toBeInTheDocument();
  });

  it("is a modal dialog as a sheet, and closes on Escape", async () => {
    const onClose = vi.fn();
    render(<ContentPanel tabs={[html]} activeId={html.id} {...panelProps()} docked={false} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: /content/ });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalled();
  });

  it("traps Tab inside the sheet", async () => {
    render(<ContentPanel tabs={[html]} activeId={html.id} {...panelProps()} docked={false} />);
    const dialog = screen.getByRole("dialog", { name: /content/ });
    const first = within(dialog).getByRole("tab", { name: /Alert mix/ });
    first.focus();
    // Shift+Tab from the first stop wraps to the last one (the document frame), not the chat behind
    await userEvent.tab({ shift: true });
    expect(document.activeElement?.tagName).toBe("IFRAME");
  });
});

describe("A document tab reads its bytes", () => {
  it("retries an artifact in place after a temporary read failure", async () => {
    const report = tabFromArtifact({ id: "report", kind: "html", title: "Report", url: "/api/sessions/s/artifacts/report" })!;
    const request = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 503 })
      .mockResolvedValueOnce(new Response("<p>recovered report</p>"));
    vi.stubGlobal("fetch", request);

    render(<ContentPanel tabs={[report]} activeId={report.id} {...panelProps()} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("HTTP 503");
    await userEvent.click(screen.getByRole("button", { name: "retry document" }));
    const frame = await within(screen.getByRole("tabpanel")).findByTitle("Report");
    expect(frame.getAttribute("srcdoc")).toContain("recovered report");
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("fetches a Markdown file and renders it at reading measure", async () => {
    const notes = tabFromAttachment({
      id: "notes-1",
      kind: "file",
      url: "/attachments/notes-1",
      mime: "text/markdown",
      title: "notes.md",
    })!;
    const request = vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "17" },
      text: async () => "# Notes\n\nhello",
    }));
    vi.stubGlobal("fetch", request);
    render(<ContentPanel tabs={[notes]} activeId={notes.id} {...panelProps()} />);
    expect(await screen.findByText("Notes")).toBeInTheDocument();
    expect(screen.getByText("hello")).toBeInTheDocument();
    expect(request).toHaveBeenCalledWith("/attachments/notes-1", expect.objectContaining({ signal: expect.anything() }));
  });

  it("renders a PDF attachment in the built-in viewer with a way out", () => {
    const pdf = tabFromAttachment({
      id: "pdf-1",
      kind: "file",
      url: "/attachments/pdf-1",
      mime: "application/pdf",
      title: "report.pdf",
    })!;
    render(<ContentPanel tabs={[pdf]} activeId={pdf.id} {...panelProps()} />);
    const frame = within(screen.getByRole("tabpanel")).getAllByTitle("report.pdf")[0];
    expect(frame.tagName).toBe("IFRAME");
    expect(frame).toHaveAttribute("src", "/attachments/pdf-1");
    expect(within(screen.getByRole("tabpanel")).getByRole("link", { name: "open original" })).toHaveAttribute(
      "href",
      "/attachments/pdf-1",
    );
  });

  it("plays an audio attachment in the panel with controls", () => {
    const song = tabFromAttachment({
      id: "song-1",
      kind: "audio",
      url: "/attachments/song-1",
      mime: "audio/mpeg",
      title: "track.mp3",
    })!;
    render(<ContentPanel tabs={[song]} activeId={song.id} {...panelProps()} />);
    const audio = within(screen.getByRole("tabpanel")).getByLabelText("track.mp3");
    expect(audio.tagName).toBe("AUDIO");
    expect(audio).toHaveAttribute("src", "/attachments/song-1");
    expect(audio).toHaveAttribute("controls");
    expect(within(screen.getByRole("tabpanel")).getByRole("link", { name: "open original" })).toHaveAttribute(
      "href",
      "/attachments/song-1",
    );
  });

  it("falls back to a file card when audio cannot be played", () => {
    const song = tabFromAttachment({
      id: "song-2",
      kind: "audio",
      url: "/attachments/song-2",
      mime: "audio/mpeg",
      title: "broken.mp3",
    })!;
    render(<ContentPanel tabs={[song]} activeId={song.id} {...panelProps()} />);
    fireEvent.error(within(screen.getByRole("tabpanel")).getByLabelText("broken.mp3"));
    expect(within(screen.getByRole("tabpanel")).getByText("this audio could not be played here.")).toBeInTheDocument();
  });

  it("plays a video attachment in the panel with controls", () => {
    const clip = tabFromAttachment({
      id: "clip-1",
      kind: "video",
      url: "/attachments/clip-1",
      mime: "video/mp4",
      title: "walkthrough.mp4",
    })!;
    render(<ContentPanel tabs={[clip]} activeId={clip.id} {...panelProps()} />);
    const video = within(screen.getByRole("tabpanel")).getByLabelText("walkthrough.mp4");
    expect(video.tagName).toBe("VIDEO");
    expect(video).toHaveAttribute("src", "/attachments/clip-1");
    expect(video).toHaveAttribute("controls");
    expect(within(screen.getByRole("tabpanel")).getByRole("link", { name: "open original" })).toHaveAttribute(
      "href",
      "/attachments/clip-1",
    );
  });

  it("falls back to a file card when a video cannot be played", () => {
    const clip = tabFromAttachment({
      id: "clip-2",
      kind: "video",
      url: "/attachments/clip-2",
      mime: "video/mp4",
      title: "broken.mp4",
    })!;
    render(<ContentPanel tabs={[clip]} activeId={clip.id} {...panelProps()} />);
    fireEvent.error(within(screen.getByRole("tabpanel")).getByLabelText("broken.mp4"));
    expect(within(screen.getByRole("tabpanel")).getByText("this video could not be played here.")).toBeInTheDocument();
    expect(within(screen.getByRole("tabpanel")).getByRole("link", { name: "open file" })).toHaveAttribute(
      "href",
      "/attachments/clip-2",
    );
  });

  it("fetches an HTML file into the same opaque-origin sandbox", async () => {
    const report = tabFromAttachment({
      id: "report-1",
      kind: "file",
      url: "/attachments/report-1",
      mime: "text/html",
      title: "report.html",
    })!;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => "21" }, text: async () => "<p>report body</p>" })),
    );
    render(<ContentPanel tabs={[report]} activeId={report.id} {...panelProps()} />);
    const frame = await within(await screen.findByRole("tabpanel")).findByTitle("report.html");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    const srcdoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("<p>report body</p>");
    expect(srcdoc).toContain("data-aviary-theme");
  });
});

describe("A message link — the panel on a plain click, the browser on a modified one", () => {
  it("opens an http(s) link in the panel", async () => {
    const onOpenLink = vi.fn();
    render(<Markdown text="[the fleet](https://grafana.example/d/fleet)" onOpenLink={onOpenLink} />);
    await userEvent.click(screen.getByRole("link", { name: "the fleet" }));
    expect(onOpenLink).toHaveBeenCalledWith("https://grafana.example/d/fleet");
  });

  it("leaves a modified click to the browser", () => {
    const onOpenLink = vi.fn();
    render(<Markdown text="[the fleet](https://grafana.example/d/fleet)" onOpenLink={onOpenLink} />);
    fireEvent.click(screen.getByRole("link", { name: "the fleet" }), { metaKey: true });
    expect(onOpenLink).not.toHaveBeenCalled();
  });
});

describe("App — artifacts are the push channel", () => {
  it("keeps artifacts from the detail read even when the list is a projection", async () => {
    // the bridge's list rows carry artifacts: []; the detail read is the authority. Without this,
    // a pushed dashboard would never reach the panel.
    await openCoral();
    const toggle = screen.getByTestId("content-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    const panel = screen.getByTestId("content-panel");
    const frame = within(within(panel).getByRole("tabpanel")).getByTitle("Alert mix, last 7 days");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(within(panel).getByRole("tab", { name: /Grafana/ })).toHaveAttribute("aria-selected", "false");
  });

  it("opens a link in an agent's words as a URL tab", async () => {
    await openCoral();
    // the transcript's link is the third way in: normal click opens the panel, modifier is the browser's
    await userEvent.click(screen.getByRole("link", { name: "storage capacity sweep" }));
    const panel = screen.getByTestId("content-panel");
    expect(within(panel).getByRole("tab", { name: "grafana.example.com" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    const frame = within(within(panel).getByRole("tabpanel")).getByTitle("grafana.example.com");
    expect(frame).toHaveAttribute("sandbox", SITE_SANDBOX);
    expect(frame).toHaveAttribute("src", "https://grafana.example.com/d/fleet");
  });

  it("adds an auto artifact to the strip quietly — no panel, no selection change", async () => {
    const key = Object.keys(fixtureSessions).find((name) => fixtureSessions[name].some((item) => item.id === "sess-main"))!;
    const base = fixtureSessions[key].find((item) => item.id === "sess-main")!;
    const auto = {
      ...base,
      artifacts: [{ ...pushedArtifacts.html, open: "auto" as const, sessionId: "sess-main" }],
    };
    render(
      <App
        connector={new FakeConnector(undefined, { [key]: [auto] }, 0, undefined, { projections: true })}
        now={fixtureNow}
      />,
    );
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-sess-main"));
    await waitFor(() => expect(screen.getByTestId("content-toggle")).toHaveAttribute("aria-label", "open content (1 tab)"));
    // the push never pulls the panel open or takes over the selection
    expect(screen.queryByTestId("content-panel")).toBeNull();
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByRole("tab", { name: /Alert mix/ })).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true");
  });

  it("auto artifacts follow the session unless closed, not only a first-visit snapshot", async () => {
    const key = Object.keys(fixtureSessions).find((name) => fixtureSessions[name].some((item) => item.id === "sess-main"))!;
    const base = fixtureSessions[key].find((item) => item.id === "sess-main")!;
    const auto = {
      ...base,
      artifacts: [{ ...pushedArtifacts.html, open: "auto" as const, sessionId: "sess-main" }],
    };
    // a saved session with no open tabs but no close mark: the auto artifact is still offered
    writeContentStore(
      {
        open: false,
        sessions: {
          [readKey("coral", "aerie-main", "sess-main")]: { tabs: [], closed: [] },
        },
      },
      "avery",
    );
    render(
      <App
        connector={new FakeConnector(undefined, { [key]: [auto] }, 0, undefined, { projections: true })}
        now={fixtureNow}
      />,
    );
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-sess-main"));
    await waitFor(() => expect(screen.getByTestId("content-toggle")).toHaveAttribute("aria-label", "open content (1 tab)"));
  });

  it("keeps a closed auto-opened artifact closed after a reload", async () => {
    const key = Object.keys(fixtureSessions).find((name) => fixtureSessions[name].some((item) => item.id === "sess-main"))!;
    const base = fixtureSessions[key].find((item) => item.id === "sess-main")!;
    const auto = {
      ...base,
      artifacts: [{ ...pushedArtifacts.html, open: "auto" as const, sessionId: "sess-main" }],
    };
    const draw = () =>
      render(
        <App
          connector={new FakeConnector(undefined, { [key]: [auto] }, 0, undefined, { projections: true })}
          now={fixtureNow}
        />,
      );
    const openSession = async () => {
      await screen.findByRole("navigation", { name: "agents" });
      if (!screen.queryByTestId("session-sess-main")) {
        await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
      }
      await userEvent.click(await screen.findByTestId("session-sess-main"));
      await screen.findByTestId("session-detail");
    };

    const first = draw();
    await openSession();
    await waitFor(() => expect(screen.getByTestId("content-toggle")).toHaveAttribute("aria-label", "open content (1 tab)"));
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByRole("tab", { name: /Alert mix/ })).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("content-tab-close-artifact:a-1"));
    // the close is durable before the window goes away: the tab is gone and its id is remembered closed
    await waitFor(() => {
      const saved = JSON.parse(window.localStorage.getItem("aviary.user.avery.content") ?? "{}");
      const entry = Object.values(saved.sessions ?? {})[0] as { tabs?: { id: string }[]; closed?: string[] } | undefined;
      expect(entry?.tabs ?? []).toEqual([]);
      expect(entry?.closed ?? []).toContain("artifact:a-1");
    });
    await userEvent.click(screen.getByTestId("content-toggle"));
    await waitFor(() => expect(screen.queryByTestId("content-panel")).toBeNull());
    first.unmount();

    draw();
    await openSession();
    expect(screen.queryByTestId("content-panel")).toBeNull();
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.queryByRole("tab", { name: /Alert mix/ })).toBeNull();
  });

  it("closes and reopens with its tabs intact", async () => {
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByTestId("content-panel")).toBeInTheDocument();
    await userEvent.click(screen.getByTestId("content-toggle"));
    await waitFor(() => expect(screen.queryByTestId("content-panel")).toBeNull());
    expect(screen.getByTestId("content-toggle")).toHaveAttribute("aria-expanded", "false");

    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByTestId("content-panel")).toBeInTheDocument();
    expect(screen.getByTestId(`content-tab-${html.id}`)).toHaveAttribute("aria-selected", "true");
  });

  it("lets the keyboard resize the panel and remembers the width", async () => {
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    const handle = screen.getByTestId("content-resizer");
    expect(handle).toHaveAttribute("aria-valuenow", "420");
    handle.focus();
    // the panel's seam is on its left edge: ArrowLeft makes the panel wider
    await userEvent.keyboard("{ArrowLeft}{ArrowLeft}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "452"));
    expect(window.localStorage.getItem("aviary.user.avery.panelWidth")).toBe("452");
    await userEvent.keyboard("{Home}");
    await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "420"));
  });

  it("lets the panel grow past the old 720 px cap on a wide window, stopping with room for the chat", async () => {
    expect(panelMaxWidth(1600, 336)).toBe(1064);
    expect(panelMaxWidth(1600, 336, true)).toBe(1400);
    expect(panelMaxWidth(1180, 560)).toBe(420);
    expect(panelMaxWidth(0, 336)).toBe(PANEL_MAX);
    const original = window.innerWidth;
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 1600 });
    try {
      await openCoral();
      await userEvent.click(screen.getByTestId("content-toggle"));
      const handle = screen.getByTestId("content-resizer");
      expect(handle).toHaveAttribute("aria-valuemax", "1064");
      handle.focus();
      for (let step = 0; step < 20; step += 1) await userEvent.keyboard("{ArrowLeft}");
      await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "740"));
      expect(window.localStorage.getItem("aviary.user.avery.panelWidth")).toBe("740");
      for (let step = 0; step < 25; step += 1) await userEvent.keyboard("{ArrowLeft}");
      await waitFor(() => expect(handle).toHaveAttribute("aria-valuenow", "1064"));
      expect(window.localStorage.getItem("aviary.user.avery.panelWidth")).toBe("1064");
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: original });
    }
  });
});

describe("Home — the agent and the session in the panel", () => {
  const coralAgent = agents.find((agent) => agent.id === "coral")!;
  const coralSession = fixtureSessions["coral/aerie-main"].find((session) => session.id === "sess-main")!;
  const home = (onOpenAgent = vi.fn()) => ({
    agent: coralAgent,
    session: coralSession,
    runtime: coralAgent.runtimes[0],
    now: fixtureNow,
    onOpenAgent,
  });

  it("shows the agent and the current session when the panel has nothing open", () => {
    const onOpenAgent = vi.fn();
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={home(onOpenAgent)} homeActive />);
    expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true");
    const sheet = screen.getByTestId("content-home");
    expect(sheet).toHaveTextContent("Coral");
    expect(sheet).toHaveTextContent("the thread");
    expect(sheet).toHaveTextContent("anthropic/claude-opus-4.6");
    expect(sheet).toHaveTextContent("aerie · coral");
  });

  it("offers close all tabs on the home tab, but home itself cannot be closed", async () => {
    const onCloseTabs = vi.fn();
    render(
      <ContentPanel
        tabs={[html, url]}
        title="the thread"
        {...panelProps()}
        activeId={html.id}
        home={home()}
        onCloseTabs={onCloseTabs}
      />,
    );
    fireEvent.contextMenu(screen.getByTestId("content-tab-home"));
    expect(screen.queryByTestId("content-tab-menu-close")).toBeNull();
    expect(screen.queryByTestId("content-tab-menu-close-others")).toBeNull();
    await userEvent.click(screen.getByTestId("content-tab-menu-close-all"));
    expect(onCloseTabs).toHaveBeenCalledWith([html.id, url.id]);
  });

  it("reads facts in two groups, with a status badge and a quieter provider than the model", () => {
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={home()} homeActive />);
    const facts = screen.getByTestId("content-home").querySelector(".content-home-facts")!;
    const groups = facts.querySelectorAll(".fact-group");
    expect(groups).toHaveLength(2);
    expect(groups[0]).toHaveTextContent("status");
    expect(groups[0]).toHaveTextContent("model");
    expect(groups[0]).toHaveTextContent("context");
    expect(groups[1]).toHaveTextContent("harness");
    expect(groups[1]).toHaveTextContent("active");
    expect(facts.querySelector(".status-badge")).toHaveTextContent("idle");
    expect(facts.querySelector(".fact-model-provider")).toHaveTextContent("anthropic/");
    expect(facts.querySelector(".fact-model-name")).toHaveTextContent("claude-opus-4.6");
    expect(facts.querySelector(".fact-runtime-kind")).toHaveTextContent("aerie");
    expect(facts.querySelector(".fact-runtime-instance")).toHaveTextContent("coral");
    // each property is one reusable row (label + value), including the context meter
    const rows = facts.querySelectorAll(".fact-row");
    expect(rows).toHaveLength(7);
    for (const row of rows) {
      expect(row.querySelector("dt")).not.toBeNull();
      expect(row.querySelector("dd")).not.toBeNull();
    }
  });


  it("opens the conversation colour wheel from a colour button and marks the agent's hue", async () => {
    const onPickTheme = vi.fn();
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), theme: { hue: 180 }, inheritedHue: 18, onPickTheme }}
        homeActive
      />,
    );
    const trigger = screen.getByTestId("colour-trigger");
    expect(trigger).toHaveTextContent("the session's 180°");
    expect(trigger.querySelector(".color-trigger-swatch")?.getAttribute("style")).toContain("--swatch-hue: 180");
    expect(screen.queryByTestId("swatch-180")).toBeNull();
    await userEvent.click(trigger);
    const dialog = screen.getByRole("dialog", { name: "conversation colour" });
    expect(within(dialog).getByTestId("swatch-180")).toHaveAttribute("aria-pressed", "true");
    // the agent's hue is both ringed on the wheel and named by the bubble below it
    const agentSwatch = within(dialog).getByTestId("swatch-22.5");
    expect(agentSwatch).toHaveClass("is-agent");
    expect(agentSwatch).toHaveAccessibleName("colour 22.5 — the agent's colour");
    expect(dialog.querySelector(".color-agent-hue")).toBeTruthy();
    await userEvent.click(within(dialog).getByTestId("swatch-180"));
    expect(onPickTheme).toHaveBeenCalledWith(180);
    // the popover stays open while trying colours on
    expect(screen.getByRole("dialog", { name: "conversation colour" })).toBeInTheDocument();
  });

  it("names the human's pick on the colour button and offers the reset in its popover", async () => {
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), theme: { hue: 180 }, pickedHue: 180, inheritedHue: 18, onPickTheme: vi.fn() }}
        homeActive
      />,
    );
    const trigger = screen.getByTestId("colour-trigger");
    expect(trigger).toHaveTextContent("your pick · 180°");
    expect(screen.queryByRole("button", { name: "use the agent's 18°" })).toBeNull();
    await userEvent.click(trigger);
    expect(screen.getByRole("button", { name: "use the agent's 18°" })).toBeInTheDocument();
  });

  it("lists live task progress under its own tasks heading", () => {
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{
          ...home(),
          progress: [
            {
              id: "render",
              label: "Rendering the video",
              percent: 40,
              etaSeconds: 120,
              state: "active",
              at: fixtureNow.toISOString(),
              updatedAt: fixtureNow.toISOString(),
            },
          ],
        }}
        homeActive
      />,
    );
    const tasks = screen.getByTestId("content-home").querySelector(".content-home-tasks");
    expect(tasks).toHaveTextContent("tasks");
    expect(tasks).toHaveTextContent("Rendering the video");
    expect(tasks).toHaveTextContent("40%");
  });

  it("gives the agent's artifacts a files heading and opens one from here", async () => {
    const onOpenArtifact = vi.fn();
    const artifact: Artifact = { id: "art-1", kind: "html", title: "Fleet report", html: "<p>ok</p>" };
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), artifacts: [artifact], onOpenArtifact }}
        homeActive
      />,
    );
    const files = screen.getByTestId("content-home").querySelector(".content-home-files");
    expect(files).toHaveTextContent("files");
    expect(files).toHaveTextContent("1");
    await userEvent.click(screen.getByRole("button", { name: /open Fleet report/ }));
    expect(onOpenArtifact).toHaveBeenCalledWith(artifact);
    expect(screen.getByTestId("content-home")).toHaveTextContent("html");
  });

  it("shows one harness fact, beside the model and the context", () => {
    // 2026-12-10: the harness moved out of its own footer into the session's properties
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={home()} homeActive />);
    const facts = screen.getByTestId("content-home").querySelector(".content-home-facts");
    expect(facts).toHaveTextContent("model");
    expect(facts).toHaveTextContent("harness");
    expect(facts).toHaveTextContent("context");
  });

  it("does not print a creation time the harness only copied from the last activity", () => {
    // DSH reports no creation time; printing updatedAt twice made "started" and "active" identical
    const same = { ...coralSession, createdAt: fixtureNow.toISOString(), updatedAt: fixtureNow.toISOString() };
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={{ ...home(), session: same }} homeActive />);
    const facts = screen.getByTestId("content-home").querySelector(".content-home-facts");
    expect(facts).toHaveTextContent("active");
    expect(facts).not.toHaveTextContent("started");
  });

  it("does not print two timestamps that read the same age", () => {
    // 2 h 01 vs 2 h 00 are different times but both read "2h ago" — one line says both facts
    const at = (minutesAgo: number) => new Date(fixtureNow.getTime() - minutesAgo * 60_000).toISOString();
    const sameBucket = { ...coralSession, createdAt: at(121), updatedAt: at(120) };
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={{ ...home(), session: sameBucket }} homeActive />);
    const facts = screen.getByTestId("content-home").querySelector(".content-home-facts");
    expect(facts).not.toHaveTextContent("started");
  });

  it("says when the session is read-only and who owns it", () => {
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), session: { ...coralSession, surface: "feishu", acceptsTurns: false } }}
        homeActive
      />,
    );
    const sheet = screen.getByTestId("content-home");
    expect(sheet).toHaveTextContent("feishu");
    expect(sheet).toHaveTextContent("read-only");
  });

  it("renames the session title in place: auto-saved, Escape cancels, a blank field keeps the name", async () => {
    const onRename = vi.fn(async () => {});
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={{ ...home(), onRename }} homeActive />);
    const titleButton = () => screen.getByTestId("session-title");
    expect(titleButton()).toHaveTextContent("the thread");
    expect(screen.queryByRole("button", { name: /^save/i })).toBeNull();

    await userEvent.click(titleButton());
    const editor = screen.getByTestId("session-title-input");
    expect(editor).toHaveFocus();
    expect(screen.queryByRole("button", { name: /^save/i })).toBeNull();
    await userEvent.clear(editor);
    await userEvent.type(editor, "Renamed{Escape}");
    expect(screen.queryByTestId("session-title-input")).toBeNull();
    expect(titleButton()).toHaveTextContent("the thread");
    expect(onRename).not.toHaveBeenCalled();

    await userEvent.click(titleButton());
    const blank = screen.getByTestId("session-title-input");
    await userEvent.clear(blank);
    await userEvent.keyboard("{Enter}");
    expect(titleButton()).toHaveTextContent("the thread");
    expect(onRename).not.toHaveBeenCalled();

    await userEvent.click(titleButton());
    const typed = screen.getByTestId("session-title-input");
    await userEvent.clear(typed);
    await userEvent.type(typed, "Release triage");
    await waitFor(() => expect(onRename).toHaveBeenCalledWith("Release triage"), { timeout: 2500 });
  });

  it("lets the human close and reopen the session from the home tab", async () => {
    const onSetClosed = vi.fn(async () => true);
    const { rerender } = render(
      <ContentPanel tabs={[]} title="the thread" {...panelProps()} home={{ ...home(), onSetClosed }} homeActive />,
    );
    const close = screen.getByTestId("session-close-toggle");
    expect(close).toHaveTextContent("Close");
    await userEvent.click(close);
    expect(onSetClosed).toHaveBeenCalledWith(true);
    rerender(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), session: { ...coralSession, closed: true }, onSetClosed }}
        homeActive
      />,
    );
    const button = screen.getByTestId("session-close-toggle");
    expect(button).toHaveTextContent("unclose");
    await userEvent.click(button);
    expect(onSetClosed).toHaveBeenLastCalledWith(false);
  });

  it("does not offer to close a session whose turn is still running", () => {
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), session: { ...coralSession, status: "running" }, onSetClosed: vi.fn(async () => true) }}
        homeActive
      />,
    );
    expect(screen.getByTestId("session-close-toggle")).toBeDisabled();
  });

  it("shows the agent's computed state in the hero, not only the session's", () => {
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), status: { label: "working", tone: "is-working" } }}
        homeActive
      />,
    );
    const hero = screen.getByTestId("content-home").querySelector(".content-home-status");
    expect(hero).toHaveTextContent("working");
    expect(hero).toHaveClass("is-working");
  });

  it("writes working, not idle, while a background task is still running", () => {
    const task = {
      id: "t1",
      label: "render",
      state: "active" as const,
      at: fixtureNow.toISOString(),
      updatedAt: fixtureNow.toISOString(),
    };
    const facts = () => screen.getByTestId("content-home").querySelector(".content-home-facts");
    const busy = render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), session: { ...coralSession, status: "idle", progress: [task] } }}
        homeActive
      />,
    );
    expect(facts()).toHaveTextContent("working");
    expect(facts()).not.toHaveTextContent("idle");
    // without an agent-level status the hero falls back to the same session word
    const hero = screen.getByTestId("content-home").querySelector(".content-home-status");
    expect(hero).toHaveTextContent("working");
    busy.unmount();

    // once the job is done the session is idle again
    render(
      <ContentPanel
        tabs={[]}
        title="the thread"
        {...panelProps()}
        home={{ ...home(), session: { ...coralSession, status: "idle", progress: [{ ...task, state: "done" }] } }}
        homeActive
      />,
    );
    expect(facts()).toHaveTextContent("idle");
  });

  it("opts into the full agent overview", async () => {
    const onOpenAgent = vi.fn();
    render(<ContentPanel tabs={[]} title="the thread" {...panelProps()} home={home(onOpenAgent)} homeActive />);
    await userEvent.click(screen.getByRole("button", { name: /open Coral overview/ }));
    expect(onOpenAgent).toHaveBeenCalledTimes(1);
  });

  it("stays beside documents, and comes back when chosen", async () => {
    const onHome = vi.fn();
    const { rerender } = render(
      <ContentPanel tabs={[html]} activeId={html.id} {...panelProps()} home={home()} homeActive={false} onHome={onHome} />,
    );
    expect(screen.getByTestId(`content-tab-${html.id}`)).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByTestId("content-home")).toBeNull();
    await userEvent.click(screen.getByTestId("content-tab-home"));
    expect(onHome).toHaveBeenCalled();
    rerender(<ContentPanel tabs={[html]} activeId={html.id} {...panelProps()} home={home()} homeActive onHome={onHome} />);
    expect(screen.getByTestId("content-home")).toBeInTheDocument();
    expect(screen.getByTestId(`content-tab-${html.id}`)).toHaveAttribute("aria-selected", "false");
  });
});

describe("The panel opens on home when nothing is open", () => {
  it("shows the current agent and session instead of an empty panel", async () => {
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByTestId("content-tab-home")).toHaveAttribute("aria-selected", "true");
    const sheet = screen.getByTestId("content-home");
    expect(sheet).toHaveTextContent("Fennel");
    expect(sheet).toHaveTextContent(/Release triage|old node failure/);
  });

  it("re-reads the session when the panel opens, so files written since the last poll are there", async () => {
    const connector = new FakeConnector();
    const read = vi.spyOn(connector, "getSession");
    render(<App connector={connector} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await waitFor(() => expect(read).toHaveBeenCalled());
    const before = read.mock.calls.length;
    await userEvent.click(screen.getByTestId("content-toggle"));
    await waitFor(() => expect(read.mock.calls.length).toBeGreaterThan(before));
  });
});

describe("Renaming a session from the home tab", () => {
  it("auto-saves the edited title and keeps the rail row, header and agent page in step", async () => {
    const connector = new FakeConnector();
    render(<App connector={connector} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Coral/ }));
    await userEvent.click(await screen.findByTestId("session-sess-main"));
    await screen.findByTestId("session-detail");
    await userEvent.click(await screen.findByTestId("content-toggle"));
    const home = await screen.findByTestId("content-home");
    expect(within(home).getByTestId("session-title")).toHaveTextContent("the thread");
    await userEvent.click(within(home).getByTestId("session-title"));
    const editor = within(home).getByTestId("session-title-input");
    await userEvent.clear(editor);
    await userEvent.type(editor, "Release triage");
    expect(within(home).queryByRole("button", { name: /^save/i })).toBeNull();
    // the pause auto-saves while the field stays open: no Enter, no blur, no save button
    await waitFor(
      async () => expect((await connector.getSession("coral", "aerie-main", "sess-main")).title).toBe("Release triage"),
      { timeout: 3000 },
    );
    expect(within(home).getByTestId("session-title-input")).toHaveFocus();
    await userEvent.keyboard("{Enter}");
    expect(within(home).getByTestId("session-title")).toHaveTextContent("Release triage");
    expect(screen.getByTestId("session-sess-main")).toHaveTextContent("Release triage");
    expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage");
    await userEvent.click(screen.getByTestId("agent-more-coral"));
    const card = await screen.findByTestId("agent-session-sess-main");
    expect(card).toHaveTextContent("Release triage");
  });
});

describe("Phone — the content panel is a sheet", () => {
  it("opens over the chat, closes with its X, and returns focus to the toggle", async () => {
    setViewport("narrow");
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    const dialog = screen.getByRole("dialog", { name: /content/ });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    await waitFor(() => expect(dialog).toHaveClass("is-sliding-in"));
    const frame = within(within(dialog).getByRole("tabpanel")).getByTitle("Alert mix, last 7 days");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");

    await userEvent.click(screen.getByTestId("content-close"));
    const leaving = screen.getByTestId("content-panel");
    await waitFor(() => expect(leaving).toHaveClass("is-sliding-out"));
    expect(leaving).toHaveAttribute("aria-hidden", "true");
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /content/ })).toBeNull());
    expect(screen.getByTestId("session-detail")).toBeVisible();
    await waitFor(() => expect(screen.getByTestId("content-toggle")).toHaveFocus());
  });

  it("does not reopen when a fast second tap lands on the toggle after the X closed it", async () => {
    // 2026-12-11: the sheet's X sits over the header's content toggle; a double-tap reopened the sheet
    setViewport("narrow");
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    await userEvent.click(screen.getByTestId("content-close"));
    await userEvent.click(screen.getByTestId("content-toggle"));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /content/ })).toBeNull());
  });

  it("closes with the back gesture without leaving the session", async () => {
    setViewport("narrow");
    await openCoral();
    await userEvent.click(screen.getByTestId("content-toggle"));
    expect(screen.getByRole("dialog", { name: /content/ })).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toContain("panel=1"));

    window.history.back();
    await waitFor(() => expect(screen.queryByRole("dialog", { name: /content/ })).toBeNull());
    await waitFor(() => expect(window.location.search).not.toContain("panel=1"));
    // still on the conversation, not back at the tree
    expect(screen.getByTestId("session-detail")).toBeVisible();
    expect(screen.getByTestId("mbar-back")).toBeInTheDocument();
  });
});
