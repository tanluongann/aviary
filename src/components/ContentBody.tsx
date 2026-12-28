// One tab's document. The switch is the whole renderer registry: a new content kind is one case
// here and one derivation in lib/content. Every remote payload is sandboxed; text is fetched with a
// ceiling and aborted when the tab goes away.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ContentTab } from "../lib/content";
import {
  INLINE_SANDBOX,
  artifactSendFrom,
  hasArtifactInput,
  sandboxFor,
  withArtifactBridge,
} from "../lib/content";
import { useContentTheme } from "../lib/useContentTheme";
import { Code, languageOf } from "./Code";
import { Markdown } from "./Markdown";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/primitives";
import { resolveDesktopMediaUrl, useDesktopMedia } from "../lib/desktopMedia";
import { fileDragProps } from "../lib/drag";
import { tabSource } from "../lib/transfer";

/** A harness should clamp, but the window is the last reader of a file and pays for the bytes. */
const MAX_DOC_BYTES = 2 * 1024 * 1024;

interface Loaded {
  text?: string;
  error?: string;
}

/** Fetch a document as text. An empty URL is an error, not a request for the current page. */
function useText(url: string | undefined, attempt: number): Loaded {
  const [state, setState] = useState<Loaded>({});
  useEffect(() => {
    if (!url) {
      setState({ error: "this tab has no source" });
      return;
    }
    const controller = new AbortController();
    let live = true;
    setState({});
    (async () => {
      // In the macOS shell, documents are fetched once by the Electron main process into its blob
      // cache and then read from aviary-blob:// on every reopen; the browser just fetches the URL.
      const target = await resolveDesktopMediaUrl(url);
      if (!live) return undefined;
      const response = await fetch(target, {
        signal: controller.signal,
        headers: { accept: "text/*, application/json;q=0.9, */*;q=0.5" },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const declared = Number(response.headers.get("content-length") ?? 0);
      if (Number.isFinite(declared) && declared > MAX_DOC_BYTES) {
        throw new Error("this document is too large to read here");
      }
      const text = await response.text();
      if (text.length > MAX_DOC_BYTES) throw new Error("this document is too large to read here");
      return text;
    })()
      .then((text) => {
        if (live && text !== undefined) setState({ text });
      })
      .catch((error: unknown) => {
        if (!live || (error as Error | undefined)?.name === "AbortError") return;
        setState({ error: String((error as Error | undefined)?.message ?? error) });
      });
    return () => {
      live = false;
      controller.abort();
    };
  }, [url, attempt]);
  return state;
}

function DocError({ tab, error, onRetry }: { tab: ContentTab; error: string; onRetry: () => void }) {
  return (
    <div className="content-note content-error">
      <p role="alert">could not read this document — {error}</p>
      {tab.url && (
        <>
          <Button onClick={onRetry}>retry document</Button>
          <a href={tab.url} target="_blank" rel="noopener noreferrer">
            open it directly
          </a>
        </>
      )}
    </div>
  );
}

/** Markdown, plain text and a fetched HTML file: one fetch, three renderings. */
function TextDoc({
  tab,
  onOpenLink,
  wrap,
  running = false,
  onArtifactSend,
}: {
  tab: ContentTab;
  onOpenLink: (url: string) => void;
  wrap: (html: string) => string;
  running?: boolean;
  onArtifactSend?: (text: string) => boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const { text, error } = useText(tab.url, attempt);
  if (error) return <DocError tab={tab} error={error} onRetry={() => setAttempt((n) => n + 1)} />;
  if (text === undefined) return <p className="content-note">reading…</p>;
  if (tab.kind === "html") {
    // a lazily fetched artifact keeps the same contract as an inline one: only an artifact can talk
    // back, and only when it asks for the input bridge
    const interactive = tab.id.startsWith("artifact:") && hasArtifactInput(text);
    if (interactive) {
      return (
        <ArtifactFrame tab={tab} html={withArtifactBridge(wrap(text))} running={running} onSend={onArtifactSend} />
      );
    }
    return <iframe className="content-frame" title={tab.title} sandbox={INLINE_SANDBOX} srcDoc={wrap(text)} />;
  }
  return (
    <div className="content-doc-scroll">
      {tab.kind === "markdown" ? (
        <div className="content-doc bubble-md">
          <Markdown text={text} onOpenLink={onOpenLink} />
        </div>
      ) : (
        <div className="content-doc content-code">
          <Code text={text} lang={languageOf(tab.mime ?? tab.title)} />
        </div>
      )}
    </div>
  );
}

function UrlTab({ tab }: { tab: ContentTab }) {
  if (!tab.url) return <p className="content-note">this tab has no URL</p>;
  return (
    <div className="content-url">
      <div className="content-urlbar">
        <span className="content-url-text" title={tab.url}>
          {tab.url}
        </span>
        <a href={tab.url} target="_blank" rel="noopener noreferrer">
          open in browser <Icon name="external" size={12} />
        </a>
      </div>
      <div className="content-frame-wrap">
        {/* a site that refuses framing stays blank; the toolbar's link is the way out */}
        <iframe
          className="content-frame"
          src={tab.url}
          title={tab.title}
          sandbox={sandboxFor(tab.url)}
          referrerPolicy="no-referrer"
        />
      </div>
    </div>
  );
}

function FileCard({
  tab,
  fallback = false,
  reason,
}: {
  tab: ContentTab;
  fallback?: boolean;
  reason?: string;
}) {
  const src = useDesktopMedia(tab.url, tab.mime);
  const source = tabSource(tab);
  return (
    <div className="content-file" {...fileDragProps(source?.url && src ? { ...source, url: src } : source)}>
      <Icon name="file" size={24} />
      <p className="content-file-title">{tab.title}</p>
      {tab.mime && <p className="content-file-meta">{tab.mime}</p>}
      <p className="content-note">{reason ?? (fallback ? "this picture could not be shown here." : "no preview for this file.")}</p>
      {tab.url && (
        <a className="btn btn-primary" href={src ?? tab.url} target="_blank" rel="noopener noreferrer">
          open file
        </a>
      )}
    </div>
  );
}

function ImageTab({ tab }: { tab: ContentTab }) {
  const [failed, setFailed] = useState(false);
  const src = useDesktopMedia(tab.url, tab.mime);
  if (failed || !tab.url) return <FileCard tab={tab} fallback />;
  const source = tabSource(tab);
  return (
    <div className="content-image" {...fileDragProps(source?.url && src ? { ...source, url: src } : source)}>
      <div className="content-image-stage">
        <img
          src={src ?? tab.url}
          alt={tab.alt || tab.title}
          data-copy-image={src ?? tab.url}
          data-copy-fallback={tab.url}
          data-copy-link={tab.url}
          data-copy-title={tab.alt || tab.title}
          onError={() => setFailed(true)}
        />
      </div>
      <div className="content-caption">
        <span className="content-title" title={tab.title}>
          {tab.title}
        </span>
        <a href={src ?? tab.url} target="_blank" rel="noopener noreferrer">
          open original
        </a>
      </div>
    </div>
  );
}

function VideoTab({ tab }: { tab: ContentTab }) {
  const [failed, setFailed] = useState(false);
  // never swap a playing element's source to the cached copy: that resets metadata and aborts play
  const src = useDesktopMedia(tab.url, tab.mime, { swap: false });
  if (failed || !tab.url) {
    return <FileCard tab={tab} fallback reason="this video could not be played here." />;
  }
  const source = tabSource(tab);
  return (
    <div className="content-video" {...fileDragProps(source?.url && src ? { ...source, url: src } : source)}>
      <div className="content-video-stage">
        <video
          controls
          playsInline
          preload="metadata"
          src={src ?? tab.url}
          aria-label={tab.title || "video"}
          onError={() => setFailed(true)}
        />
      </div>
      <div className="content-caption">
        <span className="content-title" title={tab.title}>
          {tab.title}
        </span>
        <a href={src ?? tab.url} target="_blank" rel="noopener noreferrer">
          open original
        </a>
      </div>
    </div>
  );
}

/** An audio file or song: a full-width player with its title, the same shape as a clip. */
function AudioTab({ tab }: { tab: ContentTab }) {
  const [failed, setFailed] = useState(false);
  const src = useDesktopMedia(tab.url, tab.mime, { swap: false });
  if (failed || !tab.url) {
    return <FileCard tab={tab} fallback reason="this audio could not be played here." />;
  }
  const source = tabSource(tab);
  return (
    <div className="content-audio" {...fileDragProps(source?.url && src ? { ...source, url: src } : source)}>
      <div className="content-audio-stage">
        <span className="content-audio-glyph" aria-hidden="true">
          <Icon name="volume" size={26} />
        </span>
        <audio
          controls
          preload="metadata"
          src={src ?? tab.url}
          aria-label={tab.title || "audio"}
          onError={() => setFailed(true)}
        />
      </div>
      <div className="content-caption">
        <span className="content-title" title={tab.title}>
          {tab.title}
        </span>
        <a href={src ?? tab.url} target="_blank" rel="noopener noreferrer">
          open original
        </a>
      </div>
    </div>
  );
}

/**
 * A PDF is a document, not a code file: the browser's own viewer renders it in a frame (Chromium and
 * Electron both ship it), and the caption keeps a direct link for readers whose browser cannot.
 */
function PdfTab({ tab }: { tab: ContentTab }) {
  if (!tab.url) return <FileCard tab={tab} reason="this PDF has no source to open." />;
  return (
    <div className="content-pdf" {...fileDragProps(tabSource(tab))}>
      <div className="content-pdf-stage">
        <iframe className="content-frame" src={tab.url} title={tab.title} />
      </div>
      <div className="content-caption">
        <span className="content-title" title={tab.title}>
          {tab.title}
        </span>
        <a href={tab.url} target="_blank" rel="noopener noreferrer">
          open original
        </a>
      </div>
    </div>
  );
}

/**
 * An artifact that opted into `aviary-input`: one text line may travel back to this session, and the
 * session's turn state travels in. The iframe is opaque-origin, so the source window is the identity
 * check; origin and payload are checked again on every message. A refused line gets an ack, so the
 * page can say so instead of looking sent.
 */
function ArtifactFrame({
  tab,
  html,
  running,
  onSend,
}: {
  tab: ContentTab;
  html: string;
  running: boolean;
  onSend?: (text: string) => boolean;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const sendNow = useRef(onSend);
  sendNow.current = onSend;
  const runningNow = useRef(running);
  runningNow.current = running;

  const post = useCallback((message: unknown) => {
    frame.current?.contentWindow?.postMessage(message, "*");
  }, []);
  const postTurn = useCallback(() => {
    post({ aviary: 1, type: "turn", state: runningNow.current ? "running" : "idle" });
  }, [post]);

  useEffect(() => {
    const receive = (event: MessageEvent) => {
      const source = frame.current?.contentWindow;
      // only this frame, and only an opaque origin can be this frame
      if (!source || event.source !== source) return;
      if (event.origin !== "null") return;
      const text = artifactSendFrom(event.data);
      if (!text) return;
      let ok = false;
      try {
        ok = sendNow.current ? sendNow.current(text) : false;
      } catch {
        ok = false;
      }
      post({ aviary: 1, type: "ack", ok });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [post]);

  // The page may have been reloaded by a new artifact: the state it missed is posted on load.
  useEffect(() => postTurn(), [postTurn, running]);

  return (
    <iframe
      ref={frame}
      className="content-frame"
      title={tab.title}
      sandbox={INLINE_SANDBOX}
      srcDoc={html}
      onLoad={postTurn}
    />
  );
}

export function ContentBody({
  tab,
  onOpenLink,
  onArtifactSend,
  running = false,
}: {
  tab: ContentTab;
  onOpenLink: (url: string) => void;
  /** an opted-in artifact's line, as the reader of this session; absent means it cannot be sent */
  onArtifactSend?: (text: string) => boolean;
  /** the session has a turn running, for the artifact's own controls */
  running?: boolean;
}) {
  const wrap = useContentTheme();
  switch (tab.kind) {
    case "html":
      if (tab.html !== undefined) {
        // only an artifact (not a `ui` part or a fetched file) can talk back, and only if it asks
        const interactive = tab.id.startsWith("artifact:") && hasArtifactInput(tab.html);
        if (interactive) {
          return <ArtifactFrame tab={tab} html={withArtifactBridge(wrap(tab.html))} running={running} onSend={onArtifactSend} />;
        }
        return <iframe className="content-frame" title={tab.title} sandbox={INLINE_SANDBOX} srcDoc={wrap(tab.html)} />;
      }
      return <TextDoc tab={tab} onOpenLink={onOpenLink} wrap={wrap} running={running} onArtifactSend={onArtifactSend} />;
    case "url":
      return <UrlTab tab={tab} />;
    case "image":
      return <ImageTab tab={tab} />;
    case "audio":
      return <AudioTab tab={tab} />;
    case "video":
      return <VideoTab tab={tab} />;
    case "pdf":
      return <PdfTab tab={tab} />;
    case "markdown":
    case "text":
      return <TextDoc tab={tab} onOpenLink={onOpenLink} wrap={wrap} running={running} onArtifactSend={onArtifactSend} />;
    case "file":
      return <FileCard tab={tab} />;
  }
}
