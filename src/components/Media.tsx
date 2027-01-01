import { useRef, useState, type MouseEvent } from "react";
import type { Attachment } from "../types";
import { formatClock } from "../lib/voice";
import { INLINE_SANDBOX, fileKind, tabFromAttachment } from "../lib/content";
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
export function VoicePlayer({ attachment, onOpen }: { attachment: Attachment; onOpen?: (attachment: Attachment) => void }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  const [current, setCurrent] = useState(0);
  const [duration, setDuration] = useState((attachment.durationMs ?? 0) / 1000);
  const [failed, setFailed] = useState(false);
  // Keep the element's source stable while it loads or plays: swapping to the cached blob mid-play
  // resets metadata to 0:00 and rejects a pending play() with AbortError.
  const src = useDesktopMedia(attachment.url, attachment.mime, { swap: false });
  const source = attachmentSource(attachment, src ?? attachment.url);

  const toggle = () => {
    const element = audio.current;
    if (!element || failed) return;
    if (playing) {
      element.pause();
      return;
    }
    void element.play().catch((error: unknown) => {
      // A load interrupted by a source/effect change is not a dead codec; leave the player alive.
      if ((error as { name?: string } | undefined)?.name === "AbortError") return;
      if ((error as { name?: string } | undefined)?.name === "NotSupportedError") setFailed(true);
    });
  };

  const retry = () => {
    setCurrent(0);
    setDuration((attachment.durationMs ?? 0) / 1000);
    setPlaying(false);
    setFailed(false);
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
        <span className="voice-failed">
          <button type="button" className="voice-retry" onClick={retry}>
            try again
          </button>
          <a className="voice-download" href={src ?? attachment.url} download={attachment.title || "voice-message"}>
            open voice note
          </a>
        </span>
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
        <OpenContent attachment={attachment} onOpen={onOpen} />
        <ShareButton source={source} title={label} className="voice-action" size={13} testId={`share-attachment-${attachment.id}`} />
        <DownloadButton source={source} title={label} className="voice-action" size={13} testId={`download-attachment-${attachment.id}`} />
      </span>
    </div>
  );
}

const isPdf = (attachment: Attachment) => {
  const mime = (attachment.mime ?? "").split(";")[0].trim().toLowerCase();
  return mime === "application/pdf" || mime === "application/x-pdf" || /\.pdf$/i.test(attachment.title ?? attachment.alt ?? "");
};

/**
 * A document in the thread: a quiet PDF card. Clicking it reads in the content panel (the same
 * place the explicit open pill goes); without a panel it falls back to a download.
 */
function PdfCard({ attachment, onOpen }: { attachment: Attachment; onOpen?: (attachment: Attachment) => void }) {
  const title = attachment.title || attachment.alt || "document.pdf";
  const src = useDesktopMedia(attachment.url, attachment.mime);
  const source = attachmentSource(attachment, src ?? attachment.url);
  const activate = () => {
    if (onOpen) onOpen(attachment);
    else if (source) void downloadSource(source);
  };
  return (
    <span className="attachment-file-row">
      <button
        type="button"
        className="attachment-file attachment-pdf"
        onClick={activate}
        aria-label={onOpen ? `open ${title}` : `download ${title}`}
        data-testid={`pdf-attachment-${attachment.id}`}
        {...fileDragProps(source)}
      >
        <Icon name="pdf" size={16} className="attachment-pdf-icon" />
        <span className="attachment-pdf-text">
          <span className="attachment-pdf-title">{title}</span>
          <span className="attachment-pdf-kind">PDF</span>
        </span>
        <Icon name={onOpen ? "panel" : "download"} size={12} className="attachment-file-download" />
      </button>
      <ShareButton source={source} title={title} className="attachment-action" size={13} testId={`share-attachment-${attachment.id}`} />
      <DownloadButton source={source} title={title} className="attachment-action" size={13} testId={`download-attachment-${attachment.id}`} />
      <OpenContent attachment={attachment} onOpen={onOpen} />
    </span>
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

/** A connector may hand over a file part whose MIME or name says it is media; render the media. */
function mediaKind(attachment: Attachment): Attachment["kind"] {
  if (attachment.kind !== "file") return attachment.kind;
  const kind = fileKind(attachment.mime, attachment.title ?? attachment.alt);
  return kind === "image" || kind === "audio" || kind === "video" ? kind : "file";
}

function Media({ attachment, onOpen }: { attachment: Attachment; onOpen?: (attachment: Attachment) => void }) {
  const kind = mediaKind(attachment);
  const svg = attachment.mime?.toLowerCase() === "image/svg+xml";
  const src = useDesktopMedia(attachment.url, attachment.mime);
  const shown = src ?? attachment.url;
  const source = attachmentSource(attachment, shown);
  const title = attachment.title || attachment.alt || attachment.mime || "attachment";
  // A failure belongs to the URL that failed: a corrected or cached URL gets its own chance, so a
  // transient miss never leaves a picture stuck as a file link. A live delta corrected by the
  // transcript read (or the desktop blob arriving) re-renders the image instead of keeping the fallback.
  const [failedSrc, setFailedSrc] = useState<string>();
  const failed = failedSrc !== undefined && failedSrc === shown;

  if (kind === "ui") return <InlineUi attachment={attachment} onOpen={onOpen} />;
  if (kind === "image" && !svg && !failed) {
    return (
      <span className="attachment-image-wrap">
        <a
          className="attachment-image"
          href={shown}
          target="_blank"
          rel="noreferrer"
          aria-label={attachment.alt || attachment.title || "open image"}
          {...fileDragProps(source)}
        >
          <img
            src={shown}
            alt={attachment.alt || attachment.title || ""}
            loading="lazy"
            data-copy-image={shown}
            data-copy-fallback={attachment.url}
            data-copy-link={attachment.url}
            data-copy-title={attachment.alt || attachment.title || "image"}
            onError={() => setFailedSrc(shown)}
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
  if (kind === "image") {
    // an image that could not load (or an SVG) is still a file the reader can take
    return (
      <span className="attachment-file-row">
        <FileLink attachment={attachment} />
        <ShareButton source={source} title={title} className="attachment-action" size={13} testId={`share-attachment-${attachment.id}`} />
        <OpenContent attachment={attachment} onOpen={onOpen} />
      </span>
    );
  }
  if (kind === "video") {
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
  if (kind === "audio") return <VoicePlayer attachment={attachment} onOpen={onOpen} />;
  if (isPdf(attachment) && onOpen && attachment.url) return <PdfCard attachment={attachment} onOpen={onOpen} />;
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
