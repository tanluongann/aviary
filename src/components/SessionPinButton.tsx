import { Icon } from "../ui/Icon";

/** The quiet pin toggle shared by rail rows, the pinned shelf and the agent page's cards. */
export function SessionPinButton({
  pinned,
  title,
  onToggle,
  testId,
  className,
}: {
  pinned: boolean;
  title: string;
  onToggle: () => void;
  testId?: string;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={`session-action session-pin${pinned ? " is-pinned" : ""}${className ? ` ${className}` : ""}`}
      aria-label={`pin ${title}`}
      aria-pressed={pinned}
      title={pinned ? "Unpin from the top of the rail" : "Pin to the top of the rail"}
      data-testid={testId}
      onClick={(event) => {
        event.stopPropagation();
        onToggle();
      }}
    >
      <Icon name="pin" size={13} />
    </button>
  );
}
