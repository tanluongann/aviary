// One section heading everywhere: a quiet glyph, then the title in the reading tone. Pages use this
// component instead of styling their own <h3>, so every section starts with the same shape and no
// surface drifts into an iconless or differently sized heading.
import type { ReactNode } from "react";
import { Icon, type IconName } from "./Icon";

export function SectionHeader({
  icon,
  children,
  as: Heading = "h3",
  count,
  trailing,
  className = "",
}: {
  icon: IconName;
  children: ReactNode;
  as?: "h2" | "h3";
  count?: ReactNode;
  trailing?: ReactNode;
  className?: string;
}) {
  const showCount = count !== undefined && count !== null && count !== "";
  const showTrailing = trailing !== undefined && trailing !== null;
  return (
    <Heading className={`section-header${className ? ` ${className}` : ""}`}>
      <Icon name={icon} size={14} className="section-icon" />
      <span className="section-header-title">{children}</span>
      {showCount && <span className="section-count">{count}</span>}
      {showTrailing && <span className="section-header-trailing">{trailing}</span>}
    </Heading>
  );
}
