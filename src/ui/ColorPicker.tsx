// One picker for every hue choice in Aviary: the app accent, a conversation's colour (agent or
// session), and a note's colour. The same full wheel in 16 steps, the same swatch size and ring,
// and the same optional inherited-hue marker and reset control everywhere — so the three surfaces
// cannot drift apart.
import type { CSSProperties, ReactNode } from "react";

const STEP = 22.5;
const SWATCHES = Array.from({ length: 16 }, (_, index) => index * STEP);

/** The hue as the strip shows it: 0–360 mapped onto the 16 steps, 360 folded back to 0. */
export function nearestColorStep(hue: number): number {
  return Math.round(hue / STEP) % SWATCHES.length;
}

export function ColorPicker({
  value,
  onPick,
  agentHue,
  reset,
  testIdPrefix = "swatch",
  groupLabel = "colour",
  className = "",
}: {
  /** the hue in force right now — the pick, else the inherited default */
  value?: number;
  /** choose one of the wheel's hues */
  onPick: (hue: number) => void;
  /** an inherited hue to mark under the wheel (the agent's own colour) */
  agentHue?: number;
  /** a way back to the inherited/default hue, when the surface offers one */
  reset?: { label: ReactNode; active?: boolean; testId?: string; onSelect: () => void };
  /** prefix for the swatch test ids; settings uses "accent", conversations/notes "swatch" */
  testIdPrefix?: string;
  groupLabel?: string;
  className?: string;
}) {
  const mark = agentHue === undefined ? undefined : nearestColorStep(agentHue);
  return (
    <div className={`color-picker${className ? ` ${className}` : ""}`} role="group" aria-label={groupLabel}>
      <span className={`color-spectrum${mark !== undefined ? " has-marker" : ""}`}>
        <span className="color-swatches">
          {SWATCHES.map((hue, index) => {
            // the in-force hue may be an arbitrary degree; the step nearest it wears the ring
            const active = value !== undefined && nearestColorStep(value) === index;
            return (
              <button
                key={hue}
                type="button"
                className={`swatch ${active ? "is-on" : ""}`}
                style={{ "--swatch-hue": hue } as CSSProperties}
                aria-label={`colour ${hue}`}
                aria-pressed={active}
                data-testid={`${testIdPrefix}-${hue}`}
                onClick={() => onPick(hue)}
              />
            );
          })}
        </span>
        {mark !== undefined && (
          /* the inherited hue, where it sits on the wheel — the bubble points up at that step */
          <span
            className="color-agent-hue"
            style={{ left: `clamp(1.5rem, ${((mark + 0.5) / SWATCHES.length) * 100}%, calc(100% - 1.5rem))` }}
            aria-hidden="true"
          >
            agent
          </span>
        )}
      </span>
      {reset && (
        <button
          type="button"
          className={`color-reset${reset.active ? " is-on" : ""}`}
          aria-pressed={reset.active}
          data-testid={reset.testId}
          onClick={reset.onSelect}
        >
          {reset.label}
        </button>
      )}
    </div>
  );
}
