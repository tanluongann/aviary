// One status surface for the whole window: a small tinted badge, in the same tone vocabulary on an
// agent row, a session row, a card and a header. The fill and the word carry the colour and meaning;
// a tone change cross-fades and a changed word fades in instead of snapping.

// The CSS keyframe runs again because the label element is keyed by its text; the flag only turns on
// after a label change, so a freshly mounted badge does not animate.
import { useEffect, useRef, useState } from "react";
import type { StatusTone } from "../lib/derive";

export function StatusBadge({
  label,
  tone,
  size = "sm",
  className,
  testId,
}: {
  label: string;
  tone: StatusTone;
  size?: "sm" | "md" | "lg";
  className?: string;
  testId?: string;
}) {
  const [changing, setChanging] = useState(false);
  const previous = useRef(label);
  useEffect(() => {
    if (previous.current === label) return;
    previous.current = label;
    setChanging(true);
  }, [label]);
  return (
    <span
      className={`status-badge status-badge-${size} ${tone}${className ? ` ${className}` : ""}`}
      data-testid={testId}
    >
      <span key={label} className={`status-badge-label${changing ? " is-changing" : ""}`}>{label}</span>
    </span>
  );
}
