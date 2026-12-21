// The source tag is a fact about the session, not a status: the word names the surface and the dot
// says whether this window may write. Aviary-started is accent; anything else is faint.

import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { SourceTag } from "../src/components/SourceTag";
import type { Session } from "../src/types";

const session = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  title: "t",
  primary: false,
  acceptsTurns: true,
  surface: "aviary",
  origin: "session",
  items: [],
  artifacts: [],
  approvals: [],
  createdAt: "2026-12-08T00:00:00.000Z",
  asOf: "2026-12-08T00:00:00.000Z",
  ...over,
});

describe("SourceTag", () => {
  it("marks an Aviary-started session writable, in the accent", () => {
    render(<SourceTag session={session()} />);
    const tag = screen.getByTestId("source-aviary");
    expect(tag).toHaveTextContent("aviary");
    expect(tag.querySelector(".source-dot")).toBeNull();
    expect(tag).toHaveClass("is-writable");
    expect(tag.getAttribute("title")).toContain("writable");
  });

  it("marks a Feishu-bound session read-only", () => {
    render(<SourceTag session={session({ surface: "feishu", acceptsTurns: false, primary: true })} />);
    const tag = screen.getByTestId("source-feishu");
    expect(tag).toHaveTextContent("feishu");
    expect(tag).toHaveClass("is-readonly");
    expect(tag.getAttribute("title")).toContain("Feishu");
  });

  it("marks any other surface read-only", () => {
    render(<SourceTag session={session({ surface: "other", acceptsTurns: false })} />);
    expect(screen.getByTestId("source-other")).toHaveClass("is-readonly");
  });

  it("names the nightly dream lane, faint and read-only", () => {
    render(<SourceTag session={session({ surface: "dreaming", acceptsTurns: false })} />);
    const tag = screen.getByTestId("source-dreaming");
    expect(tag).toHaveTextContent("dreaming");
    expect(tag).toHaveClass("is-readonly");
    expect(tag.getAttribute("title")).toContain("dream lane");
  });

  it("names a conversation with another agent as a peer, faint and read-only", () => {
    render(<SourceTag session={session({ surface: "a2a", acceptsTurns: false, peer: { id: "willow" } })} />);
    // The surface value is `a2a` (that is the test id); the word a person reads is what the other side is.
    const tag = screen.getByTestId("source-a2a");
    expect(tag).toHaveTextContent("peer");
    expect(tag).toHaveClass("is-readonly");
    expect(tag.getAttribute("title")).toContain("another agent");
    expect(tag.getAttribute("aria-label")).toBe("source peer, read-only");
  });

  it("renders nothing when the session has no surface", () => {
    const { container } = render(<SourceTag session={session({ surface: undefined })} />);
    expect(container).toBeEmptyDOMElement();
  });
});
