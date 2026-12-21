// A round task progress: an SVG ring instead of a horizontal bar, so several tasks can sit in one
// condensed line. Indeterminate when the agent gave neither a percent nor an ETA; a check when the
// task is done. The ring is the progressbar for assistive tech; the label and note come from the view.

import type { ProgressTone } from "../lib/progress";
import { Icon } from "../ui/Icon";

export type RingTone = ProgressTone | "is-done";

export function ProgressRing({
  percent,
  tone,
  label,
  note,
  done = false,
  size = 18,
}: {
  percent?: number;
  tone: RingTone;
  /** an accessible name; the task's label */
  label: string;
  /** the words already shown beside it (percent / ETA / failed) */
  note?: string;
  done?: boolean;
  size?: number;
}) {
  const stroke = 2;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const value = done ? 100 : percent === undefined ? undefined : Math.max(0, Math.min(100, percent));
  const offset = value === undefined ? circumference * 0.7 : circumference * (1 - value / 100);
  const indeterminate = value === undefined;
  return (
    <span
      className={`progress-ring ${done ? "is-done" : tone}${indeterminate ? " is-indeterminate" : ""}`}
      style={{ width: size, height: size }}
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(value !== undefined ? { "aria-valuenow": done ? 100 : Math.round(value) } : {})}
      aria-valuetext={done ? "finished" : note}
    >
      <svg className="progress-ring-svg" viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle className="progress-ring-track" cx={size / 2} cy={size / 2} r={radius} strokeWidth={stroke} fill="none" />
        <circle
          className="progress-ring-fill"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          strokeWidth={stroke}
          fill="none"
          strokeLinecap="round"
          strokeDasharray={indeterminate ? `${circumference * 0.28} ${circumference}` : circumference}
          strokeDashoffset={indeterminate ? 0 : offset}
        />
      </svg>
      {done && <Icon name="check" size={Math.round(size * 0.55)} />}
    </span>
  );
}
