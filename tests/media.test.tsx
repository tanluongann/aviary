// Media in the transcript: a picture, a clip, a voice note, a file and a rendered payload. The player
// is exercised where a codec can fail — a dead native control must become a download, not a blank box.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Items } from "../src/components/Items";
import type { SessionItem } from "../src/types";
import { mediaSession } from "./fixtures/canonical";

const agent = { id: "fennel", name: "Fennel" };
const show = (items: SessionItem[] = mediaSession.items) => render(<Items items={items} agent={agent} />);

afterEach(() => vi.restoreAllMocks());

describe("attachments in a message", () => {
  it("renders a picture with its alt text", () => {
    const { container } = show();
    const image = screen.getByAltText("df output");
    expect(image).toHaveAttribute("src", "/attachments/sess-media/md-2-0");
    expect(container.querySelector(".attachments")).not.toBeNull();
  });

  it("previews a file part whose MIME is an image, and plays file-kind audio", () => {
    const item: SessionItem = {
      id: "file-media",
      role: "assistant",
      text: "",
      at: new Date().toISOString(),
      attachments: [
        { id: "f-0", kind: "file", url: "/attachments/f-0", mime: "image/png", title: "shot.png" },
        { id: "f-1", kind: "file", url: "/attachments/f-1", mime: "audio/mpeg", title: "song.mp3" },
      ],
    };
    show([item]);
    expect(screen.getByAltText("shot.png")).toHaveAttribute("src", "/attachments/f-0");
    expect(document.querySelector("audio")).toHaveAttribute("src", "/attachments/f-1");
  });

  it("renders a clip with controls", () => {
    const { container } = show();
    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video).toHaveAttribute("src", "/attachments/sess-media/md-3-0");
    expect(video).toHaveAttribute("controls");
    expect(video?.getAttribute("aria-label")).toBe("walkthrough.mp4");
  });

  it("renders a voice note as a player with its duration", () => {
    show();
    expect(screen.getByRole("group", { name: "voice-note.ogg" })).toBeInTheDocument();
    expect(screen.getByRole("slider", { name: "seek voice message" })).toBeInTheDocument();
    expect(screen.getByText("0:00 / 0:17")).toBeInTheDocument();
  });

  it("plays and pauses the voice note", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
    const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
    show();
    await userEvent.click(screen.getByRole("button", { name: "play voice message" }));
    expect(play).toHaveBeenCalledTimes(1);
    const audio = document.querySelector("audio")!;
    fireEvent.play(audio);
    expect(screen.getByRole("button", { name: "pause voice message" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "pause voice message" }));
    expect(pause).toHaveBeenCalledTimes(1);
  });

  it("turns a codec the browser cannot play into a download", () => {
    show();
    fireEvent.error(document.querySelector("audio")!);
    const link = screen.getByRole("link", { name: "open voice note" });
    expect(link).toHaveAttribute("href", "/attachments/sess-media/md-1-0");
    expect(link).toHaveAttribute("download", "voice-note.ogg");
  });

  it("renders a file as a download link", () => {
    show();
    const link = screen.getByRole("link", { name: "download report.pdf" });
    expect(link).toHaveAttribute("href", "/attachments/sess-media/md-4-0");
    expect(link).toHaveAttribute("download", "report.pdf");
  });

  it("renders a ui payload in a sandboxed frame with scripts, but no same-origin", () => {
    show();
    const frame = screen.getByTitle("payload");
    expect(frame.tagName).toBe("IFRAME");
    // a generated dashboard needs its scripts; an opaque origin keeps it away from the window
    expect(frame).toHaveAttribute("sandbox", "allow-scripts");
    expect(frame.getAttribute("sandbox")).not.toContain("allow-same-origin");
    const srcdoc = frame.getAttribute("srcdoc") ?? "";
    expect(srcdoc).toContain("<p>inline payload</p>");
    // the frame cannot inherit :root, so the app hands it the theme under --aviary-* names
    expect(srcdoc).toContain("data-aviary-theme");
    expect(srcdoc).toContain("color-scheme:dark");
  });

  it("offers pictures, clips, PDFs, payloads and readable files to the content panel", async () => {
    const onOpen = vi.fn();
    render(<Items items={mediaSession.items} agent={agent} onOpenAttachment={onOpen} />);
    await userEvent.click(screen.getByTestId("open-attachment-md-1-0"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-1-0", kind: "audio" }));
    await userEvent.click(screen.getByTestId("open-attachment-md-2-0"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-2-0", kind: "image" }));
    await userEvent.click(screen.getByTestId("open-attachment-md-3-0"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-3-0", kind: "video" }));
    await userEvent.click(screen.getByTestId("open-attachment-md-4-0"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-4-0", mime: "application/pdf" }));
    await userEvent.click(screen.getByTestId("open-attachment-md-5-0"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-5-0", kind: "ui" }));
    await userEvent.click(screen.getByTestId("open-attachment-md-6-0"));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-6-0", mime: "text/markdown" }));
  });

  it("renders a PDF as a card that opens the panel", async () => {
    const onOpen = vi.fn();
    render(<Items items={mediaSession.items} agent={agent} onOpenAttachment={onOpen} />);
    const card = screen.getByTestId("pdf-attachment-md-4-0");
    expect(card).toHaveTextContent("report.pdf");
    expect(card).toHaveTextContent("PDF");
    await userEvent.click(card);
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "md-4-0", mime: "application/pdf" }));
  });

  it("warms the desktop blob cache without swapping a playing audio source", async () => {
    const cache = vi.fn().mockResolvedValue("aviary-blob://media/1234");
    window.aviaryDesktop = { media: { cached: () => null, cache } };
    try {
      show([mediaSession.items[0]]);
      const audio = document.querySelector("audio")!;
      expect(audio).toHaveAttribute("src", "/attachments/sess-media/md-1-0");
      await vi.waitFor(() => expect(cache).toHaveBeenCalled());
      // the source stays stable for the mounted player; the cached copy is for the next visit
      expect(audio).toHaveAttribute("src", "/attachments/sess-media/md-1-0");
    } finally {
      delete window.aviaryDesktop;
    }
  });

  it("keeps the audio player when play() is interrupted by a load, and offers retry on a failed source", async () => {
    const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockRejectedValue(Object.assign(new Error("aborted"), { name: "AbortError" }));
    show();
    await userEvent.click(screen.getByRole("button", { name: "play voice message" }));
    expect(play).toHaveBeenCalled();
    // still a player, not collapsed to a link
    expect(screen.getByRole("slider", { name: "seek voice message" })).toBeInTheDocument();
    fireEvent.error(document.querySelector("audio")!);
    expect(screen.getByRole("link", { name: "open voice note" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "try again" })).toBeInTheDocument();
  });

  it("does not draw an empty bubble around a media-only row", () => {
    show();
    for (const id of ["md-1", "md-3", "md-5"]) {
      expect(screen.getByTestId(`item-${id}`).querySelector(".bubble")).toBeNull();
    }
    // the rows with words keep their bubble
    expect(screen.getByTestId("item-md-2").querySelector(".bubble")).not.toBeNull();
  });

  it("falls back to a file when a picture cannot load, and never opens an SVG as an image", () => {
    const broken = mediaSession.items.find((item) => item.id === "md-2")!;
    const svg: SessionItem = {
      ...broken,
      id: "svg",
      attachments: [{ id: "svg-0", kind: "image", url: "/attachments/svg", mime: "image/svg+xml", title: "chart.svg" }],
    };
    show([broken, svg]);
    fireEvent.error(screen.getByAltText("df output"));
    expect(screen.getByRole("link", { name: "download image/png" })).toBeInTheDocument();
    // an SVG is a document with script if opened top-level; it stays a file
    expect(screen.getByRole("link", { name: "download chart.svg" })).toBeInTheDocument();
    expect(screen.queryByAltText("chart.svg")).toBeNull();
  });

  it("retries a failed picture when its URL is corrected by the transcript read", () => {
    const base = mediaSession.items.find((item) => item.id === "md-2")!;
    const live: SessionItem = {
      ...base,
      attachments: base.attachments!.map((attachment) => ({
        ...attachment,
        url: `/attachments/sess-media/${attachment.id}`,
      })),
    };
    const { rerender } = render(<Items items={[live]} agent={agent} />);
    fireEvent.error(screen.getByAltText("df output"));
    expect(screen.getByRole("link", { name: "download image/png" })).toBeInTheDocument();
    const corrected: SessionItem = {
      ...base,
      attachments: base.attachments!.map((attachment) => ({
        ...attachment,
        url: `/api/attachments/fennel/sess-media/${attachment.id}`,
      })),
    };
    rerender(<Items items={[corrected]} agent={agent} />);
    expect(screen.queryByRole("link", { name: "download image/png" })).toBeNull();
    expect(screen.getByAltText("df output")).toHaveAttribute(
      "src",
      "/api/attachments/fennel/sess-media/md-2-0",
    );
  });

  it("renders a failed picture from the desktop's local copy once it is cached", async () => {
    const cache = vi.fn().mockResolvedValue("aviary-blob://media/1234");
    window.aviaryDesktop = { media: { cached: () => null, cache } };
    try {
      show([mediaSession.items.find((item) => item.id === "md-2")!]);
      fireEvent.error(screen.getByAltText("df output"));
      expect(screen.getByRole("link", { name: "download image/png" })).toBeInTheDocument();
      await vi.waitFor(() =>
        expect(screen.getByAltText("df output")).toHaveAttribute("src", "aviary-blob://media/1234"),
      );
    } finally {
      delete window.aviaryDesktop;
    }
  });
});
