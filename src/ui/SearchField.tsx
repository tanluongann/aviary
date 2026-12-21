// One search input everywhere: icon + input with the same height, border, focus and label wiring.
// Pages pass their layout class (admin panel vs the agent page) without rebuilding the markup.
import { Icon } from "./Icon";

export function SearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  testId,
  className = "",
  iconSize = 14,
}: {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  ariaLabel?: string;
  testId?: string;
  className?: string;
  iconSize?: number;
}) {
  return (
    <label className={`search-field${className ? ` ${className}` : ""}`}>
      <Icon name="search" size={iconSize} />
      <input
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        data-testid={testId}
      />
    </label>
  );
}
