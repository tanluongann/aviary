import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ColorPicker, ColorPickerButton, nearestColorStep } from "../src/ui/ColorPicker";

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
    const active = screen.getByTestId("swatch-157.5");
    expect(active).toHaveAttribute("aria-pressed", "true");
    expect(active).toHaveClass("is-on", "is-agent");
    expect(active).toHaveAccessibleName("colour 157.5 — the agent's colour");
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

describe("ColorPickerButton — the compact door onto the wheel", () => {
  it("carries the colour in force, opens the wheel in a popover, and dismisses on Escape or an outside click", () => {
    const picked = vi.fn();
    render(
      <ColorPickerButton
        value={90}
        onPick={picked}
        agentHue={180}
        label="your pick · 90°"
        reset={{ label: "use the app default", onSelect: vi.fn() }}
      />,
    );
    const trigger = screen.getByTestId("colour-trigger");
    expect(trigger).toHaveTextContent("your pick · 90°");
    expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAccessibleName("colour — your pick · 90°");
    expect(screen.queryByRole("dialog")).toBeNull();

    fireEvent.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    const dialog = screen.getByRole("dialog", { name: "colour" });
    expect(within(dialog).getByTestId("swatch-90")).toHaveAttribute("aria-pressed", "true");
    const agentSwatch = within(dialog).getByTestId("swatch-180");
    expect(agentSwatch).toHaveClass("is-agent");
    expect(agentSwatch).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(dialog).getByTestId("swatch-135"));
    expect(picked).toHaveBeenCalledWith(135);
    // stays open so colours can be tried on
    expect(screen.getByRole("dialog", { name: "colour" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(trigger).toHaveFocus();

    fireEvent.click(trigger);
    expect(screen.getByRole("dialog", { name: "colour" })).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows the app default through a hollow swatch when no hue is in force", () => {
    render(<ColorPickerButton value={undefined} onPick={vi.fn()} label="the app default" />);
    const swatch = screen.getByTestId("colour-trigger").querySelector(".color-trigger-swatch");
    expect(swatch).toHaveClass("is-default");
    expect(swatch?.getAttribute("style")).toBeNull();
  });
});
