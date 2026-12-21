// A turn that ended in an error is not a message from the agent: it is a failed turn. The card sits at
// the transcript tail where the reply would have been, so a provider refusal (or a transport failure)
// reads as a fact instead of an empty session that looks idle.

import type { SessionError } from "../types";
import { formatAge } from "../lib/derive";
import { StatusBadge } from "./StatusBadge";

export function TurnError({
  error,
  now,
  onResend,
  onAcknowledge,
}: {
  error: SessionError;
  now: Date;
  /** the same words as a fresh turn; absent when there is nothing safe to resend */
  onResend?: () => void;
  /** clear this failed turn's alert; absent when the surface has no place to remember it */
  onAcknowledge?: () => void;
}) {
  const meta = [
    error.code,
    error.turn !== undefined ? `turn ${error.turn}` : undefined,
    error.at ? formatAge(error.at, now) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="turn-error" role="alert" data-testid="turn-error">
      <div className="turn-error-head">
        <StatusBadge label="failed" tone="is-offline" />
        <span className="turn-error-title">the last turn did not finish</span>
        {meta && <span className="turn-error-meta">{meta}</span>}
      </div>
      <p className="turn-error-message">{error.message}</p>
      {(onResend || onAcknowledge) && (
        <div className="turn-error-actions">
          {onResend && (
            <button type="button" onClick={onResend}>
              resend the message
            </button>
          )}
          {onAcknowledge && (
            <button type="button" onClick={onAcknowledge} data-testid="acknowledge-error">
              acknowledge
            </button>
          )}
        </div>
      )}
    </div>
  );
}
