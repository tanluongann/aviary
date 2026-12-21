// The narrow-viewport chrome for a screen with no conversation (settings): back, then a plain label.
// The chat does not use this bar — its own header carries the back control beside the agent and session.

import { Icon } from "../ui/Icon";

export function DetailBar({ label, onBack }: { label?: string; onBack: () => void }) {
  return (
    <header className="mbar">
      <button type="button" className="mbar-back" onClick={onBack} aria-label="back to agents" data-testid="mbar-back">
        <Icon name="chevron" size={16} className="mbar-back-icon" />
        <span>agents</span>
      </button>
      {label && <span className="mbar-title">{label}</span>}
    </header>
  );
}
