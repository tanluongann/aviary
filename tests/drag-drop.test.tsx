// Files move across the window boundary: Finder/Explorer drops become chat attachments or local
// preview tabs, and chat media / content documents drag out as copies (native drag in the macOS shell,
// DownloadURL in a browser).

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { Attachments } from "../src/components/Media";
import { ContentPanel } from "../src/components/ContentPanel";
import { tabFromAttachment, tabFromUrl } from "../src/lib/content";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents, fixtureNow } from "./fixtures/canonical";
import type { Attachment } from "../src/types";

const transfer = (list: File[]) => ({
  types: ["Files"],
  files: list,
  effectAllowed: "all",
  dropEffect: "none",
  setData: vi.fn(),
  getData: vi.fn(),
});

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { aviaryDesktop?: unknown }).aviaryDesktop;
});

describe("files dragged in from Finder/Explorer", () => {
  it("drops files on the conversation into the composer's attachments", async () => {
    const withFiles = agents.map((agent) =>
      agent.id === "fennel"
        ? {
            ...agent,
            runtimes: agent.runtimes.map((runtime) => ({
              ...runtime,
              capabilities: { ...runtime.capabilities, files: true },
            })),
          }
        : agent,
    );
    render(<App connector={new FakeConnector(withFiles)} now={fixtureNow} />);
    const detail = await screen.findByTestId("session-detail");
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    const data = transfer([file]);
    fireEvent.dragOver(detail, { dataTransfer: data });
    expect(await screen.findByText("drop files to attach")).toBeInTheDocument();
    fireEvent.drop(detail, { dataTransfer: data });
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();
    expect(screen.queryByText("drop files to attach")).toBeNull();
    expect(screen.getByRole("button", { name: "send" })).toBeEnabled();
  });

  it("opens files dropped on the right panel as local preview tabs, not persisted descriptors", async () => {
    const create = vi.fn(() => "blob:local-drop");
    const previousCreate = URL.createObjectURL;
    const previousRevoke = URL.revokeObjectURL;
    Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: create });
    Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: vi.fn() });
    try {
      render(<App connector={new FakeConnector()} now={fixtureNow} />);
      await screen.findByTestId("session-detail");
      await userEvent.click(screen.getByTestId("content-toggle"));
      const panel = await screen.findByTestId("content-panel");
      const file = new File(["png"], "shot.png", { type: "image/png" });
      const data = transfer([file]);
      fireEvent.dragOver(panel, { dataTransfer: data });
      expect(await screen.findByText("drop files to open")).toBeInTheDocument();
      fireEvent.drop(panel, { dataTransfer: data });
      const tab = await screen.findByRole("tab", { name: /shot\.png/ });
      expect(tab).toHaveAttribute("aria-selected", "true");
      expect(create).toHaveBeenCalledTimes(1);
      expect(screen.queryByText("drop files to open")).toBeNull();
      await waitFor(() => {
        const saved = window.localStorage.getItem("aviary.user.avery.content") ?? "";
        expect(saved).not.toContain("local:");
      });
    } finally {
      if (previousCreate === undefined) delete (URL as { createObjectURL?: unknown }).createObjectURL;
      else Object.defineProperty(URL, "createObjectURL", { configurable: true, writable: true, value: previousCreate });
      if (previousRevoke === undefined) delete (URL as { revokeObjectURL?: unknown }).revokeObjectURL;
      else Object.defineProperty(URL, "revokeObjectURL", { configurable: true, writable: true, value: previousRevoke });
    }
  });
});

describe("dragging content out as files", () => {
  const image: Attachment = {
    id: "att-img",
    kind: "image",
    url: "/api/attachments/s/att-img",
    mime: "image/png",
    title: "Shot.png",
  };
  const file: Attachment = {
    id: "att-file",
    kind: "file",
    url: "/api/attachments/s/att-file",
    mime: "text/plain",
    title: "Notes.txt",
  };

  it("asks the macOS shell for a native drag of a chat picture or file", () => {
    const startDrag = vi.fn(async () => ({ ok: true }));
    (window as { aviaryDesktop?: unknown }).aviaryDesktop = { startDrag };
    const { container } = render(<Attachments attachments={[image, file]} />);
    const data = transfer([]);
    expect(fireEvent.dragStart(container.querySelector(".attachment-image")!, { dataTransfer: data })).toBe(false);
    expect(startDrag).toHaveBeenCalledWith({
      url: "/api/attachments/s/att-img",
      filename: "Shot.png",
      mime: "image/png",
    });
    fireEvent.dragStart(container.querySelector(".attachment-file")!, { dataTransfer: data });
    expect(startDrag).toHaveBeenLastCalledWith({
      url: "/api/attachments/s/att-file",
      filename: "Notes.txt",
      mime: "text/plain",
    });
  });

  it("falls back to a copy DownloadURL in a browser", () => {
    const { container } = render(<Attachments attachments={[image]} />);
    const data = transfer([]);
    fireEvent.dragStart(container.querySelector(".attachment-image")!, { dataTransfer: data });
    expect(data.effectAllowed).toBe("copy");
    expect(data.setData).toHaveBeenCalledWith(
      "DownloadURL",
      expect.stringMatching(/^image\/png:Shot\.png:https?:\/\/.+\/api\/attachments\/s\/att-img$/),
    );
  });

  it("drags an open content tab out as the same file", () => {
    const startDrag = vi.fn(async () => ({ ok: true }));
    (window as { aviaryDesktop?: unknown }).aviaryDesktop = { startDrag };
    const tab = tabFromAttachment(image)!;
    render(
      <ContentPanel
        tabs={[tab]}
        activeId={tab.id}
        title="a picture"
        docked
        width={420}
        onActivate={vi.fn()}
        onCloseTab={vi.fn()}
        onOpen={vi.fn()}
        onClose={vi.fn()}
        onResize={vi.fn()}
      />,
    );
    const button = screen.getByRole("tab", { name: /Shot\.png/ });
    expect(button).toHaveAttribute("draggable", "true");
    fireEvent.dragStart(button, { dataTransfer: transfer([]) });
    expect(startDrag).toHaveBeenCalledWith({
      url: "/api/attachments/s/att-img",
      filename: "Shot.png",
      mime: "image/png",
    });
  });

  it("leaves link-only tabs without a file drag", () => {
    const tab = tabFromUrl("https://example.com/page")!;
    render(
      <ContentPanel
        tabs={[tab]}
        activeId={tab.id}
        title="a link"
        docked
        width={420}
        onActivate={vi.fn()}
        onCloseTab={vi.fn()}
        onOpen={vi.fn()}
        onClose={vi.fn()}
        onResize={vi.fn()}
      />,
    );
    expect(screen.getByRole("tab", { name: /example\.com/ })).not.toHaveAttribute("draggable", "true");
  });
});
