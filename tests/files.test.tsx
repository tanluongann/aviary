// Files in the composer: the paperclip exists only where the harness advertises `files`, a picked batch
// is bounded by the contract, and the bytes leave with the words (or on their own).

import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Composer, MAX_FILES } from "../src/components/Composer";
import { fixtureSessions } from "./fixtures/canonical";

const session = fixtureSessions["fennel/dsh-agent-host:9207"][0];

const pick = (container: HTMLElement, files: File[]) => {
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  fireEvent.change(input, { target: { files } });
};

describe("the composer's paperclip", () => {
  it("does not exist when the harness does not accept files", () => {
    render(<Composer session={session} onSend={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "attach files" })).not.toBeInTheDocument();
  });

  it("attaches a file, shows it, and sends it with the words", async () => {
    const sent = vi.fn();
    const { container } = render(<Composer session={session} onSend={sent} filesInput />);
    const file = new File(["hello"], "notes.txt", { type: "text/plain" });
    pick(container, [file]);
    expect(await screen.findByText("notes.txt")).toBeInTheDocument();

    await userEvent.type(screen.getByLabelText("message"), "read this");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    expect(sent).toHaveBeenCalledWith("read this", undefined, [expect.objectContaining({ name: "notes.txt", mime: "text/plain" })]);
  });

  it("sends files without words: the attachment is the message", async () => {
    const sent = vi.fn();
    const { container } = render(<Composer session={session} onSend={sent} filesInput />);
    pick(container, [new File(["x"], "log.csv", { type: "text/csv" })]);
    // the send button is live because there is something to send, even with an empty field
    const send = screen.getByRole("button", { name: "send" });
    expect(send).toBeEnabled();
    await userEvent.click(send);
    expect(sent).toHaveBeenCalledWith("", undefined, [expect.objectContaining({ name: "log.csv" })]);
  });

  it("removes a file before sending", async () => {
    const sent = vi.fn();
    const { container } = render(<Composer session={session} onSend={sent} filesInput />);
    pick(container, [new File(["x"], "a.txt", { type: "text/plain" })]);
    await userEvent.click(await screen.findByRole("button", { name: "remove a.txt" }));
    expect(screen.queryByText("a.txt")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
    expect(sent).not.toHaveBeenCalled();
  });

  it("adds an image pasted into the field, and sends it as the message", async () => {
    const sent = vi.fn();
    render(<Composer session={session} onSend={sent} filesInput />);
    const image = new File(["png"], "screenshot.png", { type: "image/png" });
    fireEvent.paste(screen.getByLabelText("message"), {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => image }],
        files: [image],
      },
    });
    expect(await screen.findByText("screenshot.png")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    expect(sent).toHaveBeenCalledWith("", undefined, [expect.objectContaining({ name: "screenshot.png", mime: "image/png" })]);
  });

  it("does not attach a pasted image when the harness takes no files", () => {
    render(<Composer session={session} onSend={vi.fn()} />);
    const image = new File(["png"], "screenshot.png", { type: "image/png" });
    fireEvent.paste(screen.getByLabelText("message"), {
      clipboardData: {
        items: [{ kind: "file", type: "image/png", getAsFile: () => image }],
        files: [image],
      },
    });
    expect(screen.queryByText("screenshot.png")).toBeNull();
  });

  it("leaves a text-only paste to the field", () => {
    render(<Composer session={session} onSend={vi.fn()} filesInput />);
    const event = fireEvent.paste(screen.getByLabelText("message"), {
      clipboardData: { items: [{ kind: "string", type: "text/plain", getAsFile: () => null }], files: [] },
    });
    // the handler does not swallow a text paste
    expect(event).toBe(true);
    expect(screen.getByRole("button", { name: "send" })).toBeDisabled();
  });

  it("stops at the contract's file count and says why", async () => {
    const { container } = render(<Composer session={session} onSend={vi.fn()} filesInput />);
    const many = Array.from({ length: MAX_FILES + 1 }, (_, index) => new File(["x"], `f${index}.txt`, { type: "text/plain" }));
    pick(container, many);
    expect(await screen.findByText(`at most ${MAX_FILES} files per message`)).toBeInTheDocument();
    expect(screen.getAllByText(/^f\d+\.txt$/)).toHaveLength(MAX_FILES);
  });
});
