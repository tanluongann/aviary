import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SectionHeader } from "../src/ui/SectionHeader";

describe("SectionHeader — the one section heading", () => {
  it("renders a quiet icon, the title, and optional count and trailing content", () => {
    render(
      <SectionHeader icon="file" count={3} trailing={<button type="button">action</button>}>
        files
      </SectionHeader>,
    );
    const heading = screen.getByRole("heading", { name: /files/ });
    expect(heading.tagName).toBe("H3");
    expect(heading).toHaveClass("section-header");
    expect(heading.querySelector("svg.section-icon")).toBeTruthy();
    expect(heading.querySelector(".section-count")).toHaveTextContent("3");
    expect(screen.getByRole("button", { name: "action" })).toBeInTheDocument();
  });

  it("can be an h2 for admin summary sections", () => {
    render(<SectionHeader as="h2" icon="people">agents</SectionHeader>);
    const heading = screen.getByRole("heading", { level: 2, name: "agents" });
    expect(heading).toHaveClass("section-header");
    expect(heading.querySelector("svg.section-icon")).toBeTruthy();
  });
});
