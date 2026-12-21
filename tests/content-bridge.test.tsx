// The artifact's one line back. jsdom does not execute a srcdoc document, so this test owns the
// frame's window: it proves the helper is present only when the document asks for it, that only the
// mounted frame can send, and that a refusal is acked instead of looking sent.

import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ContentBody } from "../src/components/ContentBody";

const opted = (html: string, id = "artifact:game") => ({ id, kind: "html" as const, title: "game", html });

const page = (marker: boolean) =>
  `<!doctype html><html><head>${marker ? '<meta name="aviary-input" content="1">' : ""}</head><body><button>attack</button></body></html>`;

describe("an artifact that opts into aviary-input", () => {
  it("gets the helper only when the marker is present, still sandboxed without same-origin", () => {
    const { unmount } = render(
      <ContentBody tab={opted(page(true))} onOpenLink={() => {}} onArtifactSend={() => true} />,
    );
    const frame = screen.getByTitle("game");
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame.getAttribute("srcdoc")).toContain("aviaryContent");
    expect(frame.getAttribute("srcdoc")).toContain("parent.postMessage");

    unmount();
    render(<ContentBody tab={opted(page(false))} onOpenLink={() => {}} onArtifactSend={() => true} />);
    expect(screen.getByTitle("game").getAttribute("srcdoc")).not.toContain("aviaryContent");
  });

  it("does not wire a ui part or a fetched file, even with the marker", () => {
    const tab = { ...opted(page(true)), id: "attachment:ui-1" };
    render(<ContentBody tab={tab} onOpenLink={() => {}} onArtifactSend={() => true} />);
    expect(screen.getByTitle("game").getAttribute("srcdoc")).not.toContain("aviaryContent");
  });

  it("sends only the frame's own line, and acks a refusal", () => {
    const onSend = vi.fn(() => true);
    render(<ContentBody tab={opted(page(true))} onOpenLink={() => {}} onArtifactSend={onSend} />);

    const frame = screen.getByTitle("game") as HTMLIFrameElement;
    const postMessage = vi.fn();
    const win = { postMessage } as unknown as Window;
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: win });

    // a message from another window is ignored
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { aviary: 1, type: "send", text: "MOVE: attack" },
        origin: "null",
        source: {} as Window,
      }),
    );
    expect(onSend).not.toHaveBeenCalled();

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { aviary: 1, type: "send", text: "MOVE: attack" },
        origin: "null",
        source: win as MessageEventSource,
      }),
    );
    expect(onSend).toHaveBeenCalledWith("MOVE: attack");
    expect(postMessage).toHaveBeenCalledWith({ aviary: 1, type: "ack", ok: true }, "*");
  });

  it("acks false when the session cannot take the line", () => {
    const postMessage = vi.fn();
    render(<ContentBody tab={opted(page(true))} onOpenLink={() => {}} />);
    const frame = screen.getByTitle("game") as HTMLIFrameElement;
    const win = { postMessage } as unknown as Window;
    Object.defineProperty(frame, "contentWindow", { configurable: true, value: win });

    window.dispatchEvent(
      new MessageEvent("message", {
        data: { aviary: 1, type: "send", text: "MOVE: attack" },
        origin: "null",
        source: win as MessageEventSource,
      }),
    );
    expect(postMessage).toHaveBeenCalledWith({ aviary: 1, type: "ack", ok: false }, "*");
  });
});
