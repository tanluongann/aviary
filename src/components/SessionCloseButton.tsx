import { useState, type MouseEvent as ReactMouseEvent } from "react";
import { Icon } from "../ui/Icon";

/** The quiet close/reopen action beside a session row; a refusal turns the glyph into an alert. */
export function SessionCloseButton({
  closed,
  title,
  blocked = false,
  onToggle,
  testId,
  className,
}: {
  /** explicitly closed in Aviary (reopening is offered), not merely terminal by status */
  closed: boolean;
  title: string;
  /** a running turn cannot be closed until it finishes or is stopped */
  blocked?: boolean;
  /** called with the visibility to apply: true to close, false to reopen */
  onToggle: (closed: boolean) => Promise<boolean>;
  testId?: string;
  className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const verb = closed ? "unclose" : "close";
  const hint = failed
    ? `Could not ${verb} this session`
    : blocked
      ? "Finish or stop the turn first"
      : closed
        ? "Reopen this session in the rail"
        : "Close this session (hide from the rail)";

  const onClick = async (event: ReactMouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    if (busy || blocked) return;
    setBusy(true);
    setFailed(false);
    try {
      if (!(await onToggle(!closed))) setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      type="button"
      className={`session-action session-close${failed ? " is-failed" : ""}${className ? ` ${className}` : ""}`}
      aria-label={failed ? `could not ${verb} ${title}` : `${verb} ${title}`}
      title={hint}
      aria-busy={busy || undefined}
      disabled={busy || blocked}
      data-testid={testId}
      onClick={onClick}
    >
      <Icon name={failed ? "alert" : closed ? "plus" : "close"} size={closed ? 12 : 13} />
    </button>
  );
}
