import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ColorPicker, nearestColorStep } from "../src/ui/ColorPicker";

describe("ColorPicker — the one hue control", () => {
  it("offers the same 16-step wheel, marks the nearest step and renders the reset handle", () => {
    const picked: number[] = [];
    render(
      <ColorPicker
        value={165}
        onPick={(hue) => picked.push(hue)}
        agentHue={165}
        reset={{ label: "use the app default", onSelect: vi.fn() }}
      />,
    );
    expect(document.querySelectorAll(".color-swatches .swatch")).toHaveLength(16);
    expect(nearestColorStep(165)).toBe(7);
    expect(screen.getByTestId("swatch-157.5")).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelector(".color-agent-hue")).toBeTruthy();
    fireEvent.click(screen.getByTestId("swatch-90"));
    expect(picked).toEqual([90]);
    expect(screen.getByRole("button", { name: "use the app default" })).toBeInTheDocument();
    expect(document.querySelector(".color-spectrum")).toHaveClass("has-marker");
  });

  it("shows the default state through the reset handle when no hue is set", () => {
    const onSelect = vi.fn();
    render(
      <ColorPicker
        value={undefined}
        onPick={vi.fn()}
        reset={{ label: "default", active: true, testId: "accent-default", onSelect }}
      />,
    );
    const reset = screen.getByTestId("accent-default");
    expect(reset).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(reset);
    expect(onSelect).toHaveBeenCalled();
    expect(document.querySelector(".color-swatches .swatch.is-on")).toBeNull();
  });
});
