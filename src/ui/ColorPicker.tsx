// One picker for every hue choice in Aviary: the app accent, a conversation's colour (agent or
// session), and a note's colour. The same full wheel in 16 steps, the same swatch size and ring,
// and the same optional inherited-hue marker and reset control everywhere — so the three surfaces
// cannot drift apart. `ColorPickerButton` is the compact door: a button carrying the colour in force
// that opens the wheel in a popover, with the agent's own hue highlighted when there is one.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Icon } from "./Icon";

const STEP = 22.5;
const SWATCHES = Array.from({ length: 16 }, (_, index) => index * STEP);

/** The hue as the strip shows it: 0–360 mapped onto the 16 steps, 360 folded back to 0. */
export function nearestColorStep(hue: number): number {
  return Math.round(hue / STEP) % SWATCHES.length;
}

export interface ColorReset {
  label: ReactNode;
  active?: boolean;
  testId?: string;
  onSelect: () => void;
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
  reset?: ColorReset;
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
            const agent = mark === index;
            return (
              <button
                key={hue}
                type="button"
                className={`swatch ${active ? "is-on" : ""}${agent ? " is-agent" : ""}`}
                style={{ "--swatch-hue": hue } as CSSProperties}
                aria-label={agent ? `colour ${hue} — the agent's colour` : `colour ${hue}`}
                aria-pressed={active}
                title={agent ? "the agent's colour" : undefined}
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

/**
 * The colour control as a button carrying the colour in force, opening the wheel in a popover.
 * Picking stays open so a colour can be tried on; an outside click or Escape dismisses it.
 */
export function ColorPickerButton({
  value,
  onPick,
  agentHue,
  reset,
  label,
  testIdPrefix = "swatch",
  triggerTestId = "colour-trigger",
  groupLabel = "colour",
}: {
  /** the hue in force right now — the pick, else the inherited default */
  value?: number;
  /** choose one of the wheel's hues */
  onPick: (hue: number) => void;
  /** an inherited hue to mark under the wheel (the agent's own colour) */
  agentHue?: number;
  /** a way back to the inherited/default hue, when the surface offers one */
  reset?: ColorReset;
  /** the words the trigger carries about the colour in force */
  label: string;
  testIdPrefix?: string;
  triggerTestId?: string;
  groupLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ left: number; top: number; ready: boolean }>({
    left: 0,
    top: 0,
    ready: false,
  });

  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const trigger = triggerRef.current;
      if (!trigger) return;
      const anchor = trigger.getBoundingClientRect();
      const box = popoverRef.current?.getBoundingClientRect();
      const width = box?.width || 352;
      const height = box?.height || 140;
      const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
      const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
      const left = Math.min(Math.max(anchor.left, 8), Math.max(8, viewportW - width - 8));
      let top = anchor.bottom + 8;
      if (top + height > viewportH - 8) top = Math.max(8, anchor.top - height - 8);
      setPosition({ left, top, ready: true });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, value, agentHue, label]);

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent | MouseEvent) => {
      const target = event.target as Node;
      if (popoverRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("mousedown", onPointer, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("mousedown", onPointer, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="color-picker-button">
      <button
        ref={triggerRef}
        type="button"
        className="color-trigger"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${groupLabel} — ${label}`}
        data-testid={triggerTestId}
        onClick={() => setOpen((current) => !current)}
      >
        <span
          className={`swatch color-trigger-swatch${value === undefined ? " is-default" : ""}`}
          style={value !== undefined ? ({ "--swatch-hue": value } as CSSProperties) : undefined}
          aria-hidden="true"
        />
        <span className="color-trigger-label">{label}</span>
        <Icon name="chevron" size={10} className={`color-trigger-chevron${open ? " is-open" : ""}`} />
      </button>
      {open && (
        <div
          ref={popoverRef}
          className="popover color-popover"
          role="dialog"
          aria-label={groupLabel}
          data-testid="colour-popover"
          style={{ left: position.left, top: position.top, visibility: position.ready ? "visible" : "hidden" }}
        >
          <ColorPicker
            value={value}
            onPick={onPick}
            agentHue={agentHue}
            reset={reset}
            testIdPrefix={testIdPrefix}
            groupLabel={groupLabel}
          />
        </div>
      )}
    </div>
  );
}
