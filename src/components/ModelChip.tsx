import { useState } from "react";
import type { ModelRef } from "../types";
import { Button } from "../ui/primitives";

export function ModelChip({
  model,
  history,
  /** the phone header has one line for model · state · context: the model id is the fact there,
      the provider stays in the history popover and in the laptop header */
  compact = false,
}: {
  model?: ModelRef;
  history: { model: ModelRef; at: string }[];
  compact?: boolean;
}) {
  const [open, setOpen] = useState(false);
  if (!model) return null;
  return (
    <span className="model-chip">
      <Button variant="quiet" ariaLabel="model history" onClick={() => setOpen((v) => !v)}>
        <span className="chip chip-on">
          {compact ? model.model : `${model.provider}/${model.model}`}
          {/* the count is a laptop-header detail; the phone's one meta line keeps the model itself
              and the history stays one tap away in the popover */}
          {!compact && history.length > 1 ? <span className="chip-muted">{history.length} changes</span> : null}
        </span>
      </Button>
      {open && (
        <span className="popover" role="dialog" aria-label="model history">
          {history.length === 0 ? (
            <em>no served turns yet</em>
          ) : (
            <ol>
              {history.map((h) => (
                <li key={`${h.at}-${h.model.model}`}>
                  <code>
                    {h.model.provider}/{h.model.model}
                  </code>{" "}
                  <time>{h.at.slice(11, 16)}</time>
                </li>
              ))}
            </ol>
          )}
        </span>
      )}
    </span>
  );
}
