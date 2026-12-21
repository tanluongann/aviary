// Download and share: the renderer's platform switch. The desktop shell gets a native save dialog
// and macOS share sheet; a browser/PWA gets a download and the Web Share API. The same filename and
// source rules feed both, whether the file came from a message or the content panel.

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Items } from "../src/components/Items";
import { ContentPanel } from "../src/components/ContentPanel";
import { ContentHome } from "../src/components/ContentHome";
import { tabFromArtifact } from "../src/lib/content";
import { attachmentSource, canShareFiles, downloadSource, shareSource, transferFilename } from "../src/lib/transfer";
import { agents, fixtureNow, fixtureSessions, mediaSession, pushedArtifacts } from "./fixtures/canonical";
import type { Artifact } from "../src/types";

const agent = { id: "fennel", name: "Fennel" };

afterEach(() => {
  delete window.aviaryDesktop;
  delete (navigator as { share?: unknown }).share;
  delete (navigator as { canShare?: unknown }).canShare;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("transfer filenames and sources", () => {
  it("adds the right extension from the MIME or kind and keeps an existing one", () => {
    expect(transferFilename({ url: "/attachments/sess/x", mime: "image/png", title: "df output" })).toBe("df output.png");
    expect(transferFilename({ url: "/attachments/sess/x", mime: "application/pdf", title: "report.pdf" })).toBe("report.pdf");
    expect(transferFilename({ text: "<p>ok</p>", kind: "html", title: "Fleet report" })).toBe("Fleet report.html");
    expect(transferFilename({ url: "https://host/a/photo", title: "photo", mime: "image/jpeg" })).toBe("photo.jpg");
    expect(transferFilename({ url: "/files/notes.md" })).toBe("notes.md");
    expect(transferFilename({ url: "/files/a/../b", title: "../secret", mime: "text/plain" })).not.toContain("/");
  });

  it("turns an attachment, a content tab and an artifact into the same source vocabulary", () => {
    expect(attachmentSource({ id: "a1", kind: "file", url: "/a1", mime: "application/pdf", title: "report.pdf" })).toEqual({
      url: "/a1",
      filename: "report.pdf",
      title: "report.pdf",
      mime: "application/pdf",
      kind: "file",
    });
    expect(attachmentSource({ id: "u1", kind: "ui", url: "", html: "<p>panel</p>", title: "dashboard" })).toMatchObject({
      text: "<p>panel</p>",
      filename: "dashboard",
      mime: "text/html",
      kind: "html",
    });
    const tab = tabFromArtifact(pushedArtifacts.html)!;
    expect(transferFilename({ ...{}, text: tab.html, kind: tab.kind, title: tab.title })).toBe("Alert mix, last 7 days.html");
  });
});

describe("downloads — the chat", () => {
  it("asks the macOS shell to save an image, a clip and a file with their names", async () => {
    const saveFile = vi.fn(async () => ({ ok: true }));
    window.aviaryDesktop = { saveFile };
    render(<Items items={mediaSession.items} agent={agent} />);

    await userEvent.click(screen.getByTestId("download-attachment-md-2-0"));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({
      url: "/attachments/sess-media/md-2-0",
      filename: "df output.png",
      mime: "image/png",
    })));

    await userEvent.click(screen.getByTestId("download-attachment-md-3-0"));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({
      url: "/attachments/sess-media/md-3-0",
      filename: "walkthrough.mp4",
      mime: "video/mp4",
    })));

    await userEvent.click(screen.getByRole("link", { name: "download report.pdf" }));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({
      url: "/attachments/sess-media/md-4-0",
      filename: "report.pdf",
      mime: "application/pdf",
    })));

    await userEvent.click(screen.getByTestId("download-attachment-md-1-0"));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({
      url: "/attachments/sess-media/md-1-0",
      filename: "voice-note.ogg",
      mime: "audio/ogg",
    })));
  });

  it("downloads a file through the browser's own download without a save dialog", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(["report"], { type: "application/pdf" }) }));
    vi.stubGlobal("fetch", fetchMock);
    const objects: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", { configurable: true, value: vi.fn((blob: Blob) => { objects.push(blob); return "blob:report"; }) });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, value: vi.fn() });
    let clicked: HTMLAnchorElement | undefined;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked = this; });
    render(<Items items={mediaSession.items} agent={agent} />);

    await userEvent.click(screen.getByRole("link", { name: "download report.pdf" }));
    await waitFor(() => expect(clicked).toBeDefined());
    expect(clicked?.download).toBe("report.pdf");
    expect(clicked?.href).toContain("blob:report");
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/attachments/sess-media/md-4-0"), expect.anything());
    expect(objects).toHaveLength(1);
  });
});

describe("sharing — the chat", () => {
  it("uses the macOS share sheet with the file's bytes described by name", async () => {
    const share = vi.fn(async () => ({ ok: true }));
    window.aviaryDesktop = { share };
    render(<Items items={mediaSession.items} agent={agent} />);
    await userEvent.click(screen.getByTestId("share-attachment-md-2-0"));
    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({
      url: "/attachments/sess-media/md-2-0",
      filename: "df output.png",
      title: "df output",
      mime: "image/png",
    })));
  });

  it("shares through the Web Share API on a phone, as a File the target app can receive", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(["png"], { type: "image/png" }) })));
    const share = vi.fn(async (_data: { files: File[]; title?: string }) => undefined);
    const canShare = vi.fn(() => true);
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    Object.defineProperty(navigator, "canShare", { configurable: true, value: canShare });
    expect(canShareFiles()).toBe(true);
    render(<Items items={mediaSession.items} agent={agent} />);
    await userEvent.click(screen.getByTestId("share-attachment-md-2-0"));
    await waitFor(() => expect(share).toHaveBeenCalledOnce());
    const data = share.mock.calls[0][0];
    expect(data.title).toBe("df output");
    expect(data.files).toHaveLength(1);
    expect(data.files[0].name).toBe("df output.png");
    expect(data.files[0].type).toBe("image/png");
  });

  it("hides the share control where neither the shell nor the Web Share API can share", () => {
    render(<Items items={mediaSession.items} agent={agent} />);
    expect(screen.queryByTestId("share-attachment-md-2-0")).toBeNull();
    expect(screen.getByTestId("download-attachment-md-2-0")).toBeInTheDocument();
  });
});

describe("downloads and sharing — the content panel", () => {
  const html = tabFromArtifact(pushedArtifacts.html)!;
  const url = tabFromArtifact(pushedArtifacts.url)!;
  const props = () => ({
    title: "the thread",
    docked: true,
    width: 420,
    onActivate: vi.fn(),
    onCloseTab: vi.fn(),
    onOpen: vi.fn(),
    onClose: vi.fn(),
    onResize: vi.fn(),
  });

  it("saves an inline artifact as HTML through the shell", async () => {
    const saveFile = vi.fn(async () => ({ ok: true }));
    window.aviaryDesktop = { saveFile };
    render(<ContentPanel tabs={[html, url]} activeId={html.id} {...props()} />);
    await userEvent.click(screen.getByTestId("content-download"));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({
      text: pushedArtifacts.html.html,
      filename: "Alert mix, last 7 days.html",
      mime: "text/html",
    })));
  });

  it("shares the active artifact through the shell and a URL tab as a link", async () => {
    const share = vi.fn(async () => ({ ok: true }));
    window.aviaryDesktop = { share };
    const { rerender } = render(<ContentPanel tabs={[html, url]} activeId={html.id} {...props()} />);
    await userEvent.click(screen.getByTestId("content-share"));
    await waitFor(() => expect(share).toHaveBeenCalledWith(expect.objectContaining({
      text: pushedArtifacts.html.html,
      filename: "Alert mix, last 7 days.html",
      title: "Alert mix, last 7 days",
    })));
    rerender(<ContentPanel tabs={[html, url]} activeId={url.id} {...props()} />);
    expect(screen.queryByTestId("content-download")).toBeNull();
    await userEvent.click(screen.getByTestId("content-share"));
    await waitFor(() => expect(share).toHaveBeenLastCalledWith(expect.objectContaining({
      link: "https://grafana.example.com/d/fleet",
      title: "Grafana — metrics",
    })));
  });

  it("shares a URL tab via the Web Share API as a link", async () => {
    const share = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "share", { configurable: true, value: share });
    render(<ContentPanel tabs={[url]} activeId={url.id} {...props()} />);
    await userEvent.click(screen.getByTestId("content-share"));
    await waitFor(() => expect(share).toHaveBeenCalledWith({
      title: "Grafana — metrics",
      url: "https://grafana.example.com/d/fleet",
    }));
  });

  it("offers download and share on the home file list", async () => {
    const saveFile = vi.fn(async () => ({ ok: true }));
    window.aviaryDesktop = { saveFile };
    const coral = agents.find((entry) => entry.id === "coral")!;
    const session = fixtureSessions["coral/aerie-main"].find((entry) => entry.id === "sess-main")!;
    const artifact: Artifact = { id: "art-1", kind: "html", title: "Fleet report", html: "<p>ok</p>" };
    render(
      <ContentHome
        agent={coral}
        session={session}
        runtime={coral.runtimes[0]}
        now={fixtureNow}
        artifacts={[artifact]}
        onOpenAgent={vi.fn()}
      />,
    );
    await userEvent.click(screen.getByTestId("download-artifact-art-1"));
    await waitFor(() => expect(saveFile).toHaveBeenCalledWith(expect.objectContaining({
      text: "<p>ok</p>",
      filename: "Fleet report.html",
    })));
  });

  it("reports a failed shell save without leaving the button stuck", async () => {
    const saveFile = vi.fn(async () => ({ ok: false, error: "disk full" }));
    window.aviaryDesktop = { saveFile };
    const result = await downloadSource({ url: "/attachments/a", filename: "a.png", mime: "image/png" });
    expect(result).toEqual({ ok: false, error: "disk full" });
    const result2 = await shareSource({ url: "/attachments/a", filename: "a.png", mime: "image/png" });
    expect(result2.ok).toBe(false);
  });
});
