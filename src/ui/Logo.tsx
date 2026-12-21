// The rail's mark: a serious front-facing pirate bird — a rounded-square body with an eyepatch
// strapped both ways, small wings at the sides, a belt, little toes and a cowlick — beside the
// app's own word. It replaces the visible "agents" heading; the pane keeps a
// visually hidden h2 so the landmark and its tests stay honest.

import { useId } from "react";

export function Logo({ subtitle }: { subtitle?: string }) {
  // useId can contain colons, which would split the url(#…) fragment
  const maskId = `bird-${useId().replace(/:/g, "")}`;
  return (
    <span className="logo" aria-hidden="true">
      <svg className="logo-mark" viewBox="0 0 32 32" fill="none">
        <defs>
          <mask id={maskId}>
            <rect width="32" height="32" fill="black" />
            <g fill="white">
              <rect x="6.2" y="5.6" width="19.6" height="20.8" rx="4.6" />
              <path d="M17.2 6.4C17.6 4.8 18.4 3.8 19.6 3.2" stroke="white" strokeWidth="2.8" strokeLinecap="round" />
              <path d="M8.6 17.8 4.6 19.6" stroke="white" strokeWidth="3.4" strokeLinecap="round" />
              <path d="M23.4 17.8 27.4 19.6" stroke="white" strokeWidth="3.4" strokeLinecap="round" />
              <path d="M12.9 25 12.5 28" stroke="white" strokeWidth="3" strokeLinecap="round" />
              <path d="M12.5 28 10.9 28.9" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M12.5 28 14.1 28.9" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M19.1 25 19.5 28" stroke="white" strokeWidth="3" strokeLinecap="round" />
              <path d="M19.5 28 17.9 28.9" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
              <path d="M19.5 28 21.1 28.9" stroke="white" strokeWidth="2.4" strokeLinecap="round" />
            </g>
            <g fill="black">
              <rect x="17.3" y="9.8" width="6.6" height="5.4" rx="1.9" transform="rotate(8 20.6 12.5)" />
              <path d="M17.5 10.9 6.4 7.8" stroke="black" strokeWidth="1.9" strokeLinecap="round" />
              <path d="M23.8 12.65 26.5 13.4" stroke="black" strokeWidth="1.9" strokeLinecap="round" />
            </g>
            <rect x="6" y="20.8" width="20" height="2.2" fill="black" />
          </mask>
        </defs>
        <rect width="32" height="32" fill="currentColor" mask={`url(#${maskId})`} />
      </svg>
      <span className="logo-lines">
        <span className="logo-word">aviary</span>
        {subtitle && <span className="logo-subtitle">{subtitle}</span>}
      </span>
    </span>
  );
}
