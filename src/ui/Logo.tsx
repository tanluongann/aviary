// The V mark — three folded blades in a monochrome take on the sunset mark — beside the app's word.
// The fold is cut from the left blade and drawn at a lighter opacity so the paper layers read on any
// theme; the mark is not shown in the rail (the pane keeps a visually hidden h2 for tests).

import { useId } from "react";

const V_LEFT = "M58 97 C140.7 103.7 223.9 133.3 291 184 L393 260 L295 405 Z";
const V_RIGHT = "M294.5 183.5 C351 138.8 424 97.7 503 97 L393 260 Z";
const V_FOLD = "M393 260 C346.4 287.7 285 305 260 356 C271.1 372.8 283.7 388.4 295 405 Z";

export function Logo({ subtitle }: { subtitle?: string }) {
  // useId can contain colons, which would split the url(#…) fragment
  const foldMaskId = `vfold-${useId().replace(/:/g, "")}`;
  return (
    <span className="logo" aria-hidden="true">
      <svg className="logo-mark" viewBox="50 88 464 328" fill="none">
        <defs>
          <mask id={foldMaskId} maskUnits="userSpaceOnUse" x="50" y="88" width="464" height="328">
            <rect x="50" y="88" width="464" height="328" fill="white" />
            <path d={V_FOLD} fill="black" />
          </mask>
        </defs>
        <path d={V_LEFT} fill="currentColor" mask={`url(#${foldMaskId})`} />
        <path d={V_RIGHT} fill="currentColor" fillOpacity="0.82" />
        <path d={V_FOLD} fill="currentColor" fillOpacity="0.9" />
      </svg>
      <span className="logo-lines">
        <span className="logo-word">aviary</span>
        {subtitle && <span className="logo-subtitle">{subtitle}</span>}
      </span>
    </span>
  );
}
