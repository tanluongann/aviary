// The seam between two panes, draggable. The tree's right edge and the content panel's left edge are
// the same gesture in opposite directions: dragging towards a pane makes it wider, arrow keys do the
// same, double-click and Home return the remembered default. The width itself is the caller's, and is
// remembered there (useAppearance).

import { useRef } from "react";

/** How the resize was asked for: a pointer drag follows the cursor, while keyboard/reset jump. */
export type ResizeSource = "drag" | "keyboard" | "reset";

export function PaneResizer({
  side,
  width,
  onChange,
  min,
  max,
  defaultValue,
  label,
  testId,
  onDragStart,
  onDragEnd,
}: {
  /** which pane the seam resizes — the tree's edge grows right, the panel's edge grows left */
  side: "rail" | "panel";
  width: number;
  onChange: (width: number, source: ResizeSource) => void;
  min: number;
  max: number;
  defaultValue: number;
  /** what a screen reader calls the separator ("resize the agent list") */
  label: string;
  testId: string;
  /** a drag session lets the caller distinguish a collapsed rail being pulled open */
  onDragStart?: () => void;
  onDragEnd?: () => void;
}) {
  const drag = useRef<{ x: number; width: number } | null>(null);
  const direction = side === "rail" ? 1 : -1;
  const endDrag = (event?: { currentTarget: HTMLElement; pointerId: number }) => {
    drag.current = null;
    onDragEnd?.();
    if (event) (event.currentTarget as HTMLElement & { releasePointerCapture?: (id: number) => void }).releasePointerCapture?.(event.pointerId);
  };

  return (
    <div
      className={`pane-resizer is-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={max}
      tabIndex={0}
      data-testid={testId}
      onPointerDown={(event) => {
        (event.currentTarget as HTMLElement & { setPointerCapture?: (id: number) => void }).setPointerCapture?.(event.pointerId);
        drag.current = { x: event.clientX, width };
        onDragStart?.();
      }}
      onPointerMove={(event) => {
        if (!drag.current) return;
        onChange(drag.current.width + direction * (event.clientX - drag.current.x), "drag");
      }}
      onPointerUp={(event) => endDrag(event)}
      onPointerCancel={(event) => endDrag(event)}
      onDoubleClick={() => onChange(defaultValue, "reset")}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") {
          event.preventDefault();
          onChange(width + (side === "rail" ? -16 : 16), "keyboard");
        } else if (event.key === "ArrowRight") {
          event.preventDefault();
          onChange(width + (side === "rail" ? 16 : -16), "keyboard");
        } else if (event.key === "Home") {
          event.preventDefault();
          onChange(defaultValue, "reset");
        }
      }}
    />
  );
}
