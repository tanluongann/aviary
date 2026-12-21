// The component system: small owned primitives with one API each (DESIGN.md). No colours here — every
// value comes from a token, so the theme lives in one file.

import type { CSSProperties, ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export function Surface({ as: As = "div", tone = "base", className = "", children }: { as?: "div" | "section" | "article" | "li"; tone?: "base" | "rail" | "raised" | "inset"; className?: string; children: ReactNode }) {
  return <As className={`surface surface-${tone} ${className}`.trim()}>{children}</As>;
}

export function Stack({ gap = 3, className = "", children }: { gap?: 1 | 2 | 3 | 4 | 5 | 6; className?: string; children: ReactNode }) {
  return <div className={`stack stack-${gap} ${className}`.trim()}>{children}</div>;
}

export function Button({
  variant = "ghost",
  type = "button",
  disabled,
  onClick,
  children,
  ariaLabel,
  testId,
  className = "",
  title,
}: {
  variant?: "primary" | "ghost" | "quiet";
  type?: "button" | "submit";
  disabled?: boolean;
  onClick?: () => void;
  children: ReactNode;
  ariaLabel?: string;
  testId?: string;
  className?: string;
  title?: string;
}) {
  return (
    <button
      type={type}
      className={`btn btn-${variant}${className ? ` ${className}` : ""}`}
      disabled={disabled}
      onClick={onClick}
      aria-label={ariaLabel}
      data-testid={testId}
      title={title}
    >
      {children}
    </button>
  );
}

/** A square icon-only control: trigger, close, toggle — the same hover, focus and tap target everywhere. */
export function IconButton({
  icon,
  label,
  size = 28,
  iconSize,
  iconClassName,
  onClick,
  testId,
  className = "",
  disabled,
  expanded,
  pressed,
  controls,
  keyshortcuts,
  title,
  type = "button",
  children,
}: {
  icon: IconName;
  label: string;
  size?: number;
  iconSize?: number;
  iconClassName?: string;
  onClick?: () => void;
  testId?: string;
  className?: string;
  disabled?: boolean;
  expanded?: boolean;
  pressed?: boolean;
  controls?: string;
  keyshortcuts?: string;
  title?: string;
  type?: "button" | "submit";
  children?: ReactNode;
}) {
  const glyph = iconSize ?? (size <= 22 ? 12 : size >= 32 ? 16 : 14);
  return (
    <button
      type={type}
      className={`icon-btn${className ? ` ${className}` : ""}`}
      style={{ "--icon-btn-size": `${size}px` } as CSSProperties}
      disabled={disabled}
      onClick={onClick}
      aria-label={label}
      aria-expanded={expanded}
      aria-pressed={pressed}
      aria-controls={controls}
      aria-keyshortcuts={keyshortcuts}
      title={title}
      data-testid={testId}
    >
      <Icon name={icon} size={glyph} className={iconClassName} />
      {children}
    </button>
  );
}

export function Chip({ tone = "muted", children, title }: { tone?: "muted" | "on" | "interactive" | "status"; children: ReactNode; title?: string }) {
  return <span className={`chip chip-${tone}`} title={title}>{children}</span>;
}

export function Tag({ tone, children }: { tone: "primary" | "task"; children: ReactNode }) {
  return <span className={`tag tag-${tone}`}>{children}</span>;
}

export function Banner({ tone = "quiet", role, children }: { tone?: "quiet" | "warn" | "danger"; role?: "alert" | "status"; children: ReactNode }) {
  return <div role={role} className={`banner banner-${tone}`}>{children}</div>;
}

export function Meter({ used, window: win, label, detail }: { used: number; window: number; label: string; detail?: string }) {
  const ratio = win > 0 ? Math.min(1, Math.max(0, used / win)) : 0;
  const level = ratio > 0.85 ? "high" : ratio > 0.6 ? "mid" : "low";
  return (
    <span className="meter-wrap">
      <span role="meter" aria-label="context" aria-valuenow={used} aria-valuemin={0} aria-valuemax={win} aria-valuetext={detail ? `${label} · ${detail}` : label} className={`meter meter-${level}`}>
        <span className="meter-fill" style={{ width: `${Math.round(ratio * 100)}%` }} />
      </span>
      <span className="meter-label">{label}</span>
      {detail && <span className="meter-detail">{detail}</span>}
    </span>
  );
}
