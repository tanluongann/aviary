// The on/off control: a real checkbox (keyboard, form semantics, `.checked`) drawn as a switch track.
// Use it for every setting that is enabled or disabled; leave plain checkboxes to lists you pick from.
import type { ReactNode } from "react";

export function Switch({
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  testId,
  id,
  className = "",
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
  testId?: string;
  id?: string;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <label className={`switch${disabled ? " is-disabled" : ""}${className ? ` ${className}` : ""}`}>
      <input
        id={id}
        type="checkbox"
        role="switch"
        className="switch-input"
        checked={checked}
        disabled={disabled}
        aria-label={ariaLabel}
        onChange={(event) => onChange(event.target.checked)}
        data-testid={testId}
      />
      <span className="switch-track" aria-hidden="true">
        <span className="switch-thumb" />
      </span>
      {children !== undefined && children !== null && <span className="switch-text">{children}</span>}
    </label>
  );
}

/** Label-left / switch-right row: the one layout for every on/off setting. */
export function SwitchRow({
  label,
  checked,
  onChange,
  ariaLabel,
  disabled = false,
  testId,
  className = "",
}: {
  label: ReactNode;
  checked: boolean;
  onChange: (checked: boolean) => void;
  ariaLabel?: string;
  disabled?: boolean;
  testId?: string;
  className?: string;
}) {
  return (
    <div className={`switch-row${className ? ` ${className}` : ""}`}>
      <span>{label}</span>
      <Switch
        checked={checked}
        onChange={onChange}
        ariaLabel={ariaLabel}
        disabled={disabled}
        testId={testId}
      />
    </div>
  );
}
