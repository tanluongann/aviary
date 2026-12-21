import { useRef, useState, type MouseEvent } from "react";
import type { Attachment } from "../types";
import { formatClock } from "../lib/voice";
import { INLINE_SANDBOX, tabFromAttachment } from "../lib/content";
import { useContentTheme } from "../lib/useContentTheme";
import { Icon } from "../ui/Icon";
import { useDesktopMedia } from "../lib/desktopMedia";
import { attachmentSource, downloadSource, transferFilename } from "../lib/transfer";
import { fileDragProps } from "../lib/drag";
import { DownloadButton, ShareButton } from "./Transfer";

/**
 * A voice note plays where it was said: a small player in the bubble, not a download. The native
 * element is hidden and its events drive the controls, so the anatomy matches the rest of the window.
 * A codec the browser cannot decode is a download link, never a dead button.
 */
export function VoicePlayer({ attachment }: { attachment: Attachment }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState((attachment.durationMs ?? 0) / 1000);
  const [failed, setFailed] = useState(false);
  const src = useDesktopMedia(attachment.url, attachment.mime);
  const source = attachmentSource(attachment, src ?? attachment.url);

  const toggle = () => {
    const element = audio.current;
    if (!element || failed) return;
    if (playing) {
      element.pause();
      return;
    }
    void element.play().catch(() => setFailed(true));
  };

  const seek = (seconds: number) => {
    const element = audio.current;
    if (!element || !Number.isFinite(seconds)) return;
    element.currentTime = seconds;
    setCurrent(seconds);
  };

  const label = attachment.title || "voice message";
  return (
    <div className={`voice${failed ? " is-failed" : ""}`} role="group" aria-label={label} {...fileDragProps(source)}>
      {!failed && (
        <audio
          ref={audio}
          src={src ?? attachment.url}
          preload="metadata"
          onLoadedMetadata={(event) => {
            const value = event.currentTarget.duration;
            if (Number.isFinite(value) && value > 0) setDuration(value);
          }}
          onTimeUpdate={(event) => setCurrent(event.currentTarget.currentTime)}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => {
            setPlaying(false);
            setCurrent(0);
          }}
          onError={() => setFailed(true)}
        />
      )}
      <button
        type="button"
        className="voice-play"
        onClick={toggle}
        disabled={failed}
        aria-label={playing ? "pause voice message" : "play voice message"}
      >
        <Icon name={playing ? "pause" : "play"} size={14} />
      </button>
      {failed ? (
        <a className="voice-download" href={src ?? attachment.url} download={attachment.title || "voice-message"}>
          open voice note
        </a>
      ) : (
        <>
          <input
            className="voice-seek"
            type="range"
            min={0}
            max={duration || 0}
            step={0.1}
            value={Math.min(current, duration || 0)}
            onChange={(event) => seek(Number(event.target.value))}
            aria-label="seek voice message"
            disabled={!duration}
          />
          <span className="voice-time" aria-hidden="true">
            {formatClock(current)} / {formatClock(duration)}
          </span>
        </>
      )}
      <span className="voice-actions">
        <ShareButton source={source} title={label} className="voice-action" size={13} testId={`share-attachment-${attachment.id}`} />
        <DownloadButton source={source} title={label} className="voice-action" size={13} testId={`download-attachment-${attachment.id}`} />
      </span>
    </div>
  );
}

function FileLink({ attachment, name }: { attachment: Attachment; name?: string }) {
  const title = name || attachment.title || attachment.mime || "file";
  const src = useDesktopMedia(attachment.url, attachment.mime);
  const source = attachmentSource(attachment, src ?? attachment.url);
  const filename = source ? transferFilename(source) : attachment.title || "";
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!source || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    void downloadSource(source);
  };
  return (
    <a
      className="attachment-file"
      href={src ?? attachment.url}
      download={filename}
      aria-label={`download ${title}`}
      onClick={onClick}
      {...fileDragProps(source)}
    >
      <Icon name="file" size={14} />
      <span>{title}</span>
      <Icon name="download" size={12} className="attachment-file-download" />
    </a>
  );
}

/**
 * The way into the content panel from a message. Media is still read in place; this is the explicit
 * second gesture — read it here, or open it beside the conversation. A voice note has no panel form,
 * so it never gets one.
 */
function OpenContent({ attachment, onOpen }: { attachment: Attachment; onOpen?: (attachment: Attachment) => void }) {
  if (!onOpen || !tabFromAttachment(attachment)) return null;
  const title = attachment.title || attachment.alt || "content";
  return (
    <button
      type="button"
      className="attachment-open"
      onClick={() => onOpen(attachment)}
      aria-label={`open ${title} in the content panel`}
      data-testid={`open-attachment-${attachment.id}`}
    >
      <Icon name="panel" size={12} />
      <span>open</span>
    </button>
  );
}

/**
 * One attachment, in the shape its kind needs. An SVG travels as a file in the transcript: opening it
 * as a document on the bridge's origin would be a script with the window's own access. The panel may
 * show it through an <img>, where scripts do not run.
 */
/** An inline `ui` payload is the one media kind that is a whole document: it gets the theme contract. */
function InlineUi({ attachment, onOpen }: { attachment: Attachment; onOpen?: (attachment: Attachment) => void }) {
  const wrap = useContentTheme();
  return (
    <span className="attachment-ui-wrap">
      <iframe
        className="attachment-ui"
        title={attachment.title || "attachment"}
        sandbox={INLINE_SANDBOX}
        srcDoc={wrap(attachment.html ?? "")}
      />
      <OpenContent attachment={attachment} onOpen={onOpen} />
    </span>
  );
}

function Media({ attachment, onOpen }: { attachment: Attachment; onOpen?: (attachment: Attachment) => void }) {
  const [failed, setFailed] = useState(false);
  const svg = attachment.mime?.toLowerCase() === "image/svg+xml";
  const src = useDesktopMedia(attachment.url, attachment.mime);
  const source = attachmentSource(attachment, src ?? attachment.url);
  const title = attachment.title || attachment.alt || attachment.mime || "attachment";

  if (attachment.kind === "ui") return <InlineUi attachment={attachment} onOpen={onOpen} />;
  if (attachment.kind === "image" && !svg && !failed) {
    return (
      <span className="attachment-image-wrap">
        <a
          className="attachment-image"
          href={src ?? attachment.url}
          target="_blank"
          rel="noreferrer"
          aria-label={attachment.alt || attachment.title || "open image"}
          {...fileDragProps(source)}
        >
          <img
            src={src ?? attachment.url}
            alt={attachment.alt || attachment.title || ""}
            loading="lazy"
            data-copy-image={src ?? attachment.url}
            data-copy-fallback={attachment.url}
            data-copy-link={attachment.url}
            data-copy-title={attachment.alt || attachment.title || "image"}
            onError={() => setFailed(true)}
          />
        </a>
        <span className="attachment-actions">
          <OpenContent attachment={attachment} onOpen={onOpen} />
          <ShareButton source={source} title={title} className="attachment-action" size={13} testId={`share-attachment-${attachment.id}`} />
          <DownloadButton source={source} title={title} className="attachment-action" size={13} testId={`download-attachment-${attachment.id}`} />
        </span>
      </span>
    );
  }
  if (attachment.kind === "image" || (attachment.kind === "file" && attachment.mime?.toLowerCase().startsWith("image/"))) {
    // an image that could not load (or an SVG) is still a file the reader can take
    return (
      <span className="attachment-file-row">
        <FileLink attachment={attachment} />
        <ShareButton source={source} title={title} className="attachment-action" size={13} testId={`share-attachment-${attachment.id}`} />
        <OpenContent attachment={attachment} onOpen={onOpen} />
      </span>
    );
  }
  if (attachment.kind === "video") {
    return (
      <span className="attachment-video-wrap" {...fileDragProps(source)}>
        <video
          className="attachment-video"
          src={src ?? attachment.url}
          controls
          playsInline
          preload="metadata"
          aria-label={attachment.title || "video"}
        />
        <span className="attachment-actions">
          <OpenContent attachment={attachment} onOpen={onOpen} />
          <ShareButton source={source} title={title} className="attachment-action" size={13} testId={`share-attachment-${attachment.id}`} />
          <DownloadButton source={source} title={title} className="attachment-action" size={13} testId={`download-attachment-${attachment.id}`} />
        </span>
      </span>
    );
  }
  if (attachment.kind === "audio") return <VoicePlayer attachment={attachment} />;
  return (
    <span className="attachment-file-row">
      <FileLink attachment={attachment} />
      <ShareButton source={source} title={title} className="attachment-action" size={13} testId={`share-attachment-${attachment.id}`} />
      <OpenContent attachment={attachment} onOpen={onOpen} />
    </span>
  );
}

/** What an item carries besides words: a picture, a clip, a voice note, a file, a rendered payload. */
export function Attachments({
  attachments,
  onOpen,
}: {
  attachments: Attachment[];
  /** open one in the content panel; absent means this surface has no panel */
  onOpen?: (attachment: Attachment) => void;
}) {
  if (attachments.length === 0) return null;
  return (
    <div className="attachments">
      {attachments.map((attachment) => (
        <Media key={attachment.id} attachment={attachment} onOpen={onOpen} />
      ))}
    </div>
  );
}
