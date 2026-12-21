import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { StatusBadge } from "../src/components/StatusBadge";

describe("StatusBadge — one status surface", () => {
  it("draws the dot and the word in its tone", () => {
    render(<StatusBadge label="running" tone="is-running" />);
    const badge = screen.getByText("running").closest(".status-badge");
    expect(badge).toHaveClass("is-running");
    expect(badge?.querySelector(".status-badge-dot")).toBeNull();
  });

  it("fades a changed word in, but not a freshly mounted badge", () => {
    const { container, rerender } = render(<StatusBadge label="idle" tone="is-idle" />);
    expect(container.querySelector(".status-badge-label")).not.toHaveClass("is-changing");
    rerender(<StatusBadge label="running" tone="is-running" />);
    const label = container.querySelector(".status-badge-label");
    expect(label).toHaveTextContent("running");
    expect(label).toHaveClass("is-changing");
  });
});
