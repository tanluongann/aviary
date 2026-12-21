// The two transfer controls every surface shares: a download and a share. Both render nothing when
// the source cannot be downloaded/shared here, so a browser without the Web Share API does not grow
// a dead button; both stop the click from reaching an enclosing link or overlay.

import { useState } from "react";
import type { TransferSource } from "../lib/transfer";
import { canDownloadSource, canShareSource, downloadSource, shareSource } from "../lib/transfer";
import { Icon } from "../ui/Icon";

type ActionProps = {
  source: TransferSource | undefined;
  /** the document or media name, used for the accessible label */
  title: string;
  className?: string;
  testId?: string;
  /** optional visible text beside the glyph (for a full-size button) */
  text?: string;
  label?: string;
  size?: number;
};

export function DownloadButton({ source, title, className = "transfer-button", testId, text, label, size = 14 }: ActionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!canDownloadSource(source)) return null;
  const name = label ?? `download ${title}`;
  const onClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const result = await downloadSource(source);
    setBusy(false);
    if (!result.ok && !result.canceled && result.error) setError(result.error);
  };
  return (
    <button
      type="button"
      className={className}
      aria-label={name}
      title={error ? `${name} — ${error}` : name}
      aria-busy={busy || undefined}
      disabled={busy}
      data-testid={testId}
      onClick={onClick}
    >
      <Icon name="download" size={size} />
      {text && <span>{text}</span>}
    </button>
  );
}

export function ShareButton({ source, title, className = "transfer-button", testId, text, label, size = 14 }: ActionProps) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  if (!canShareSource(source)) return null;
  const name = label ?? `share ${title}`;
  const onClick = async (event: React.MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    if (busy) return;
    setBusy(true);
    setError(undefined);
    const result = await shareSource(source);
    setBusy(false);
    if (!result.ok && !result.canceled && result.error) setError(result.error);
  };
  return (
    <button
      type="button"
      className={className}
      aria-label={name}
      title={error ? `${name} — ${error}` : name}
      aria-busy={busy || undefined}
      disabled={busy}
      data-testid={testId}
      onClick={onClick}
    >
      <Icon name="share" size={size} />
      {text && <span>{text}</span>}
    </button>
  );
}
