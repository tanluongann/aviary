// Right-click copy in the transcript and content panel: pictures go to the clipboard as PNG, and
// text/links copy with the same platform helper. The menu is a body portal, so it works over the
// transcript and above the content panel's own overflow.

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Items } from "../src/components/Items";
import { ContentPanel } from "../src/components/ContentPanel";
import { tabFromAttachment } from "../src/lib/content";
import { mediaSession } from "./fixtures/canonical";
import type { SessionItem } from "../src/types";

class FakeClipboardItem {
  constructor(readonly items: Record<string, Blob | string>) {}
}

const setClipboard = () => {
  const writeText = vi.fn(async (_text: string) => undefined);
  const write = vi.fn(async (_items: unknown[]) => undefined);
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText, write },
  });
  vi.stubGlobal("ClipboardItem", FakeClipboardItem);
  return { writeText, write };
};

const pngResponse = () => ({
  ok: true,
  status: 200,
  blob: async () => new Blob(["png-bytes"], { type: "image/png" }),
});

const agent = { id: "fennel", name: "Fennel" };

afterEach(() => {
  delete (navigator as { clipboard?: unknown }).clipboard;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("right-click copy — chat", () => {
  it("copies a picture as PNG and offers its address", async () => {
    const { write, writeText } = setClipboard();
    vi.stubGlobal("fetch", vi.fn(async () => pngResponse()));
    render(<Items items={mediaSession.items} agent={agent} />);
    fireEvent.contextMenu(screen.getByAltText("df output"), { clientX: 100, clientY: 120 });

    const menu = await screen.findByTestId("context-menu");
    expect(menu).toHaveTextContent("Copy image");
    expect(menu).toHaveTextContent("Copy image address");
    await userEvent.click(screen.getByTestId("context-copy-image"));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
    const items = write.mock.calls[0][0] as FakeClipboardItem[];
    expect(items[0]).toBeInstanceOf(FakeClipboardItem);
    expect(items[0].items["image/png"]).toBeInstanceOf(Blob);
    expect((items[0].items["image/png"] as Blob).type).toBe("image/png");

    fireEvent.contextMenu(screen.getByAltText("df output"), { clientX: 100, clientY: 120 });
    await userEvent.click(await screen.findByTestId("context-copy-image-link"));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(writeText.mock.calls[0][0]).toMatch(/\/attachments\/sess-media\/md-2-0$/);
    expect(screen.queryByTestId("context-menu")).toBeNull();
  });

  it("copies a message's visible text, and a link address", async () => {
    const { writeText } = setClipboard();
    const items: SessionItem[] = [
      { id: "m1", role: "assistant", text: "hello from the agent", at: new Date().toISOString() },
      {
        id: "m2",
        role: "assistant",
        text: "see [the fleet](https://grafana.example.com/d/fleet)",
        at: new Date().toISOString(),
      },
    ];
    render(<Items items={items} agent={agent} />);
    fireEvent.contextMenu(screen.getByText("hello from the agent"), { clientX: 40, clientY: 50 });
    expect(await screen.findByTestId("context-copy-text")).toHaveTextContent("Copy message");
    await userEvent.click(screen.getByTestId("context-copy-text"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("hello from the agent"));

    fireEvent.contextMenu(screen.getByRole("link", { name: "the fleet" }), { clientX: 60, clientY: 70 });
    await userEvent.click(await screen.findByTestId("context-copy-link"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("https://grafana.example.com/d/fleet"));
  });

  it("closes on Escape and on an outside press", async () => {
    setClipboard();
    render(<Items items={mediaSession.items} agent={agent} />);
    fireEvent.contextMenu(screen.getByAltText("df output"), { clientX: 20, clientY: 30 });
    expect(await screen.findByTestId("context-menu")).toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByTestId("context-menu")).toBeNull());

    fireEvent.contextMenu(screen.getByAltText("df output"), { clientX: 20, clientY: 30 });
    expect(await screen.findByTestId("context-menu")).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByTestId("context-menu")).toBeNull());
  });
});

describe("right-click copy — content panel", () => {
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

  it("copies an image tab as PNG and offers its address", async () => {
    const { write, writeText } = setClipboard();
    const image = tabFromAttachment({
      id: "photo-1",
      kind: "image",
      url: "/attachments/photo-1",
      mime: "image/png",
      title: "photo.png",
    })!;
    vi.stubGlobal("fetch", vi.fn(async () => pngResponse()));
    render(<ContentPanel tabs={[image]} activeId={image.id} {...props()} />);
    fireEvent.contextMenu(screen.getByAltText("photo.png"), { clientX: 100, clientY: 100 });
    await userEvent.click(await screen.findByTestId("content-context-copy-image"));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());

    fireEvent.contextMenu(screen.getByAltText("photo.png"), { clientX: 100, clientY: 100 });
    await userEvent.click(await screen.findByTestId("content-context-copy-image-link"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/\/attachments\/photo-1$/)));
  });

  it("copies an image reported by a sandboxed artifact frame", async () => {
    const { write } = setClipboard();
    vi.stubGlobal("fetch", vi.fn(async () => pngResponse()));
    const html = { id: "artifact:report", kind: "html" as const, title: "Report", html: "<p>report</p>" };
    render(<ContentPanel tabs={[html]} activeId={html.id} {...props()} />);
    const frame = within(screen.getByRole("tabpanel")).getByTitle("Report") as HTMLIFrameElement;
    expect(frame.getAttribute("srcdoc")).toContain("data-aviary-context");
    const win = {} as Window;
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: win });
    await act(async () => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { aviary: 1, type: "context-image", url: "/artifact-photo.png", x: 12, y: 18 },
          origin: "null",
          source: win as MessageEventSource,
        }),
      );
    });
    await userEvent.click(await screen.findByTestId("context-copy-image"));
    await waitFor(() => expect(write).toHaveBeenCalledOnce());
  });

  it("copies a text document's content", async () => {
    const { writeText } = setClipboard();
    const text = {
      id: "attachment:notes-1",
      kind: "text" as const,
      title: "notes.txt",
      url: "/attachments/notes-1",
      mime: "text/plain",
    };
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => "17" },
      text: async () => "hello content doc",
    })));
    const { container } = render(<ContentPanel tabs={[text]} activeId={text.id} {...props()} />);
    await waitFor(() => expect(container.querySelector(".content-code")?.textContent).toContain("hello content doc"));
    fireEvent.contextMenu(container.querySelector(".content-code")!, { clientX: 50, clientY: 60 });
    await userEvent.click(await screen.findByTestId("content-context-copy-document"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("hello content doc"));
  });
});
