// The content panel's model. A tab is what one document in the panel is — HTML a harness pushed,
// a website, a picture, a Markdown or text file. The canonical model already carries all of it
// (`Session.artifacts`, `Attachment`), so nothing here asks a harness for a new shape; these pure
// functions turn what a connector already sends into tabs and keep the tab bookkeeping in one place.

import type { Artifact, Attachment, Session } from "../types";
import { safeHref } from "./markdown";

export type ContentKind = "html" | "url" | "image" | "audio" | "video" | "pdf" | "markdown" | "text" | "file";

/**
 * One open document. `html` is inline markup (a pushed payload or a `ui` part); `html` tabs with a
 * `url` instead are fetched and rendered in the same sandbox. Exactly one of html/url is set for a
 * tab, except a fetched HTML document, which uses url.
 */
export interface ContentTab {
  id: string;
  kind: ContentKind;
  title: string;
  html?: string;
  url?: string;
  mime?: string;
  alt?: string;
}

/**
 * Tabs for one session. The model is deliberately small:
 * - `tabs` are the documents the reader has open, in strip order.
 * - `activeId` is the selected document. `undefined` means **home** is selected — home is not a tab in
 *   the state, it is the absence of a selected document.
 * - `closed` is the durable set of tab ids the reader closed by hand. A closed tab is never re-added
 *   by a restore, a poll, an `open: "auto"` artifact or a stale URL; only an explicit open clears it.
 */
export interface ContentState {
  tabs: ContentTab[];
  activeId?: string;
  closed: string[];
}

export const EMPTY_CONTENT: ContentState = { tabs: [], closed: [] };

const ARTIFACT_PREFIX = "artifact:";
const ATTACHMENT_PREFIX = "attachment:";
const URL_PREFIX = "url:";

export const artifactTabId = (id: string) => `${ARTIFACT_PREFIX}${id}`;
export const attachmentTabId = (id: string) => `${ATTACHMENT_PREFIX}${id}`;
export const urlTabId = (href: string) => `${URL_PREFIX}${href}`;

/** Inline HTML and `ui` parts: scripts run, but in an opaque origin — never with the window's access. */
export const INLINE_SANDBOX = "allow-scripts";
/**
 * A website opened as a tab. It is already a separate origin from the window, so allowing scripts
 * and its own origin is normal browsing; no top navigation, so it cannot replace Aviary itself.
 */
export const SITE_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";

/** A same-origin document must not get `allow-same-origin` back — that would be the window's origin. */
export function sandboxFor(url: string): string {
  if (typeof window === "undefined") return INLINE_SANDBOX;
  try {
    return new URL(url, window.location.href).origin === window.location.origin ? INLINE_SANDBOX : SITE_SANDBOX;
  } catch {
    return INLINE_SANDBOX;
  }
}

/** An absolute web URL, or nothing. `safeHref` already refuses relative and non-http schemes. */
function httpUrl(value: string): string | undefined {
  const href = safeHref(value);
  if (!href) return undefined;
  try {
    const url = new URL(href);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The tab for an artifact a harness pushed, or nothing when its payload is not renderable. */
export function tabFromArtifact(artifact: Artifact): ContentTab | undefined {
  const title = artifact.title?.trim() || "artifact";
  if (artifact.kind === "html") {
    if (artifact.html) return { id: artifactTabId(artifact.id), kind: "html", title, html: artifact.html };
    // the bridge serves artifact HTML on demand at a same-origin /api URL; the content frame fetches
    // that text and renders it in the same sandbox with the theme applied
    const href = artifact.url
      ? artifact.url.startsWith("/api/")
        ? artifact.url
        : httpUrl(artifact.url)
      : undefined;
    if (!href) return undefined;
    return { id: artifactTabId(artifact.id), kind: "html", title, url: href };
  }
  // a `url` artifact must be absolute: the bridge has no artifact byte route, so a relative URL would
  // hit the SPA shell rather than the document the harness meant
  const href = artifact.url ? httpUrl(artifact.url) : undefined;
  if (!href) return undefined;
  return { id: artifactTabId(artifact.id), kind: "url", title, url: href };
}

/**
 * The tab for an attachment already in the transcript. Pictures, clips, PDFs, `ui` payloads and
 * readable files are openable; a voice note is played in place, not opened in the panel.
 */
export function tabFromAttachment(attachment: Attachment): ContentTab | undefined {
  if (attachment.kind === "ui") {
    if (!attachment.html) return undefined;
    return { id: attachmentTabId(attachment.id), kind: "html", title: attachment.title || "content", html: attachment.html };
  }
  if (attachment.kind === "image") {
    if (!attachment.url) return undefined;
    return {
      id: attachmentTabId(attachment.id),
      kind: "image",
      title: attachment.title || attachment.alt || "image",
      url: attachment.url,
      mime: attachment.mime,
      alt: attachment.alt,
    };
  }
  if (attachment.kind === "video") {
    if (!attachment.url) return undefined;
    return {
      id: attachmentTabId(attachment.id),
      kind: "video",
      title: attachment.title || "video",
      url: attachment.url,
      mime: attachment.mime,
    };
  }
  if (attachment.kind === "audio") {
    if (!attachment.url) return undefined;
    return {
      id: attachmentTabId(attachment.id),
      kind: "audio",
      title: attachment.title || attachment.alt || "audio",
      url: attachment.url,
      mime: attachment.mime,
    };
  }
  if (attachment.kind === "file") {
    if (!attachment.url) return undefined;
    return {
      id: attachmentTabId(attachment.id),
      kind: fileKind(attachment.mime, attachment.title),
      title: attachment.title || "file",
      url: attachment.url,
      mime: attachment.mime,
    };
  }
  return undefined;
}

/** What a file is, from its MIME first and its name second; anything unknown stays a file. */
export function fileKind(mime?: string, name?: string): ContentKind {
  const type = (mime ?? "").split(";")[0].trim().toLowerCase();
  const lower = (name ?? "").toLowerCase();
  if (type.startsWith("image/") || /\.(png|jpe?g|gif|webp|avif|svg)$/.test(lower)) return "image";
  if (type.startsWith("audio/") || /\.(mp3|m4a|wav|ogg|oga|opus|flac|aac|weba)$/.test(lower)) return "audio";
  if (type.startsWith("video/") || /\.(mp4|m4v|webm|mov|ogv)$/.test(lower)) return "video";
  if (type === "application/pdf" || type === "application/x-pdf" || /\.pdf$/.test(lower)) return "pdf";
  if (type === "text/html" || type === "application/xhtml+xml" || /\.html?$/.test(lower)) return "html";
  if (type === "text/markdown" || type === "text/x-markdown" || /\.(md|markdown)$/.test(lower)) return "markdown";
  if (
    type.startsWith("text/") ||
    type === "application/json" ||
    type === "application/xml" ||
    type === "application/yaml" ||
    type === "application/javascript" ||
    /\.(txt|log|json|ya?ml|toml|csv|tsv|js|ts|tsx|jsx|py|sh|css)$/.test(lower)
  ) {
    return "text";
  }
  return "file";
}

/**
 * A URL the human typed. A scheme-less host becomes https; only http(s) survives, so a `javascript:`
 * or `data:` string is refused rather than turned into a tab. `undefined` is the error the form shows.
 */
export function normalizeUrl(raw: string): string | undefined {
  const value = raw.trim();
  if (!value) return undefined;
  const explicit = /^[a-z][a-z0-9+.-]*:\/\//i.test(value) || /^(mailto|data|javascript|file|tel):/i.test(value);
  const candidate = value.startsWith("//") ? `https:${value}` : explicit ? value : `https://${value}`;
  return httpUrl(candidate);
}

/** The tab for a URL entered in the panel or clicked in an agent's message. */
export function tabFromUrl(raw: string): ContentTab | undefined {
  const href = normalizeUrl(raw);
  if (!href) return undefined;
  let title = href;
  try {
    title = new URL(href).host;
  } catch {
    /* normalizeUrl already proved this parses */
  }
  return { id: urlTabId(href), kind: "url", title, url: href };
}

/**
 * The tab named by a URL (`?tab=…`). A `url:` tab needs only its id; an `artifact:` or `attachment:`
 * tab is rebuilt from the session's own data, so it resolves only after the session has been read.
 * Undefined means "not here yet" — the caller keeps the id pending and falls back if it never lands.
 */
export function tabFromRouteId(
  id: string,
  session?: Pick<Session, "artifacts" | "items">,
): ContentTab | undefined {
  if (id.startsWith(URL_PREFIX)) return tabFromUrl(id.slice(URL_PREFIX.length));
  if (!session) return undefined;
  if (id.startsWith(ARTIFACT_PREFIX)) {
    const artifact = (session.artifacts ?? []).find((item) => artifactTabId(item.id) === id);
    return artifact ? tabFromArtifact(artifact) : undefined;
  }
  if (id.startsWith(ATTACHMENT_PREFIX)) {
    for (const item of session.items ?? []) {
      for (const attachment of item.attachments ?? []) {
        if (attachmentTabId(attachment.id) !== id) continue;
        // a panel-placed file leaves a link in the timeline; that link opens the artifact, not a copy
        const linked = attachment.artifact
          ? (session.artifacts ?? []).find((artifact) => artifact.id === attachment.artifact)
          : undefined;
        return linked ? tabFromArtifact(linked) : tabFromAttachment(attachment);
      }
    }
  }
  return undefined;
}

/** Two derivations of the same document are the same tab; a poll must not reload it for nothing. */
function sameTab(a: ContentTab, b: ContentTab): boolean {
  return (
    a.kind === b.kind &&
    a.title === b.title &&
    a.html === b.html &&
    a.url === b.url &&
    a.mime === b.mime &&
    a.alt === b.alt
  );
}

export function activateTab(state: ContentState, id: string): ContentState {
  if (state.activeId === id || !state.tabs.some((tab) => tab.id === id)) return state;
  return { ...state, activeId: id };
}

/**
 * An explicit open — a chip in the transcript, a media card, a URL form, a link, or a file card. It
 * adds or refreshes the tab, selects it, and clears its closed mark.
 */
export function openTab(state: ContentState, tab: ContentTab): ContentState {
  const closedBefore = state.closed ?? [];
  const closed = closedBefore.includes(tab.id) ? closedBefore.filter((id) => id !== tab.id) : closedBefore;
  const index = state.tabs.findIndex((current) => current.id === tab.id);
  if (index < 0) {
    return { tabs: [...state.tabs, tab], activeId: tab.id, closed };
  }
  if (sameTab(state.tabs[index], tab) && state.activeId === tab.id && closed.length === closedBefore.length) return state;
  const tabs = sameTab(state.tabs[index], tab) ? state.tabs : state.tabs.map((current, at) => (at === index ? tab : current));
  return { tabs, activeId: tab.id, closed };
}

/**
 * Close one tab. It leaves the strip and its id is recorded in `closed`; the neighbour (or home,
 * when nothing is left) takes the selection if the closed tab was the selected one.
 */
export function closeTab(state: ContentState, id: string): ContentState {
  const index = state.tabs.findIndex((tab) => tab.id === id);
  if (index < 0) return state;
  const tabs = state.tabs.filter((tab) => tab.id !== id);
  const closedBefore = state.closed ?? [];
  const closed = closedBefore.includes(id) ? closedBefore : [...closedBefore, id];
  const activeId = state.activeId === id ? (tabs[index] ?? tabs[index - 1])?.id : state.activeId;
  return activeId === undefined ? { tabs, closed } : { tabs, activeId, closed };
}

/** Close several tabs as one action (a context menu's "close other tabs" / "close all tabs"). */
export function closeTabs(state: ContentState, ids: string[]): ContentState {
  let next = state;
  for (const id of ids) next = closeTab(next, id);
  return next;
}

/**
 * Put back the tabs a previous visit had, without selecting one. The current copy of a tab wins over
 * the stored one, so an artifact that changed while the window was closed is not stale. A closed tab
 * is skipped: closing is the durable decision.
 */
export function restoreTabs(state: ContentState, tabs: ContentTab[]): ContentState {
  let next = state;
  const closed = next.closed ?? [];
  for (const tab of tabs) {
    if (closed.includes(tab.id)) continue;
    const index = next.tabs.findIndex((current) => current.id === tab.id);
    if (index < 0) {
      next = { ...next, tabs: [...next.tabs, tab] };
    } else if (!sameTab(next.tabs[index], tab)) {
      next = { ...next, tabs: next.tabs.map((current, at) => (at === index ? tab : current)) };
    }
  }
  return next;
}

/**
 * Add a tab without selecting it or opening anything — the quiet path for an `open: "auto"` artifact.
 * A closed artifact stays closed.
 */
export function addTabQuietly(state: ContentState, tab: ContentTab): ContentState {
  return restoreTabs(state, [tab]);
}

/**
 * What the session's artifacts update in the panel. Called on every read; it returns the same state
 * when nothing changed, so a five-second poll cannot reload a dashboard. Artifacts are cards on the
 * home tab and in the files pill until the reader opens them; this only refreshes tabs that are
 * already open, never adds one, and never changes the selection.
 */
export function mergeArtifacts(state: ContentState, artifacts: Artifact[]): ContentState {
  let tabs = state.tabs;
  let changed = false;
  const closed = state.closed ?? [];
  for (const artifact of artifacts) {
    const tab = tabFromArtifact(artifact);
    if (!tab || closed.includes(tab.id)) continue;
    const index = tabs.findIndex((current) => current.id === tab.id);
    if (index < 0) continue;
    if (!sameTab(tabs[index], tab)) {
      if (tabs === state.tabs) tabs = [...tabs];
      tabs[index] = tab;
      changed = true;
    }
  }
  if (!changed) return state;
  return { ...state, tabs };
}

/** The handles SessionDetail needs to turn a transcript gesture into a tab. */
export interface ContentActions {
  open: boolean;
  count: number;
  onToggle: () => void;
  onOpenLink: (url: string) => void;
  onOpenAttachment: (attachment: Attachment) => void;
  onOpenArtifact: (artifact: Artifact) => void;
}

/* ---- the theme handed to a sandboxed document ----
   A panel document lives in its own opaque-origin frame, so it cannot inherit the window's `:root`
   tokens. Before the frame is given the artifact's HTML, Aviary writes the current standard tokens
   into its head under `--aviary-*` names; the page opts in by using them, with its own fallback so it
   still reads as a standalone file. The session hue is not part of this: a document is paper, not the
   conversation's voice. */
export type ContentScheme = "dark" | "light";

export const CONTENT_THEME_VARS = [
  "--surface-0",
  "--surface-1",
  "--surface-2",
  "--surface-3",
  "--surface-rail",
  "--text",
  "--text-muted",
  "--text-faint",
  "--border",
  "--border-strong",
  "--accent",
  "--accent-ink",
  "--warn",
  "--danger",
  "--font-sans",
  "--font-mono",
  "--radius-sm",
  "--radius-md",
  "--radius-lg",
  "--radius-xl",
] as const;

export type ContentThemeValues = Partial<Record<(typeof CONTENT_THEME_VARS)[number], string>>;

/** The two edges keep their published names: documents were told to use `--aviary-line`, not the token. */
const PUBLISHED: Partial<Record<(typeof CONTENT_THEME_VARS)[number], string>> = {
  "--border": "--aviary-line",
  "--border-strong": "--aviary-line-strong",
};

/** The `:root` block (a `<style>` payload) a frame can read; names are namespaced, never raw tokens. */
export function contentThemeCss(scheme: ContentScheme, values: ContentThemeValues): string {
  const vars = CONTENT_THEME_VARS.map((name) => {
    const value = values[name]?.trim();
    return value ? `${PUBLISHED[name] ?? name.replace(/^--/, "--aviary-")}:${value};` : "";
  }).join("");
  return `:root{color-scheme:${scheme};${vars}}`;
}

/** Put the theme before the artifact's own head, so its styles can use the variables as they load. */
export function withContentTheme(html: string, css: string): string {
  const tag = `<style data-aviary-theme>${css}</style>`;
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (match) => `${match}${tag}`);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${tag}</head>`);
  return `${tag}${html}`;
}

/**
 * A sandboxed document's right-click bridge: the parent owns the copy menu and the clipboard, so the
 * frame only reports what was clicked (an image, a link, a selection, or the document text). Inputs
 * and editable fields keep their native menu. Appended after the fragment so it also works for a
 * document with no <head> or <body>.
 */
export function artifactContextScript(): string {
  return (
    `<script data-aviary-context>(function(){` +
    `if(window.__aviaryContext)return;window.__aviaryContext=1;` +
    `document.addEventListener("contextmenu",function(event){` +
    `var target=event.target;if(!target||!target.closest)return;` +
    `if(target.closest("input,textarea,select,[contenteditable=''],[contenteditable='true']"))return;` +
    `var image=target.closest("img");` +
    `if(image){var url=image.currentSrc||image.src||"";if(!url)return;event.preventDefault();` +
    `try{parent.postMessage({aviary:1,type:"context-image",url:String(url),x:event.clientX||0,y:event.clientY||0},"*");}catch(e){}return;}` +
    `var selection="";try{selection=String(window.getSelection&&window.getSelection().toString()||"").trim();}catch(e){}` +
    `var anchor=target.closest("a");var link=anchor&&anchor.href?String(anchor.href):"";` +
    `var text="";try{text=String(document.body&&(document.body.innerText||document.body.textContent)||"").trim().slice(0,120000);}catch(e){}` +
    `if(!selection&&!link&&!text)return;event.preventDefault();` +
    `try{parent.postMessage({aviary:1,type:"context-text",selection:selection,link:link,text:text,x:event.clientX||0,y:event.clientY||0},"*");}catch(e){}` +
    `});})();</script>`
  );
}

/** Add the right-click reporter to a wrapped content document (idempotent). */
export function withArtifactContext(html: string): string {
  if (html.includes("data-aviary-context")) return html;
  return `${html}${artifactContextScript()}`;
}

/* ---- the artifact's one line back ----
   A document in the panel is agent output in an opaque-origin frame: it cannot reach the window, the
   harness or the API, and the theme variables were the only thing crossing into it. An artifact that
   opts in with `<meta name="aviary-input" content="1">` is also given a one-line helper and may send
   one text line back; the window turns that line into a user message for the same session. The window
   answers with the turn state so the page can disable its controls while the agent works, and with an
   ack so a refused line does not look sent. Nothing else crosses: no HTML, no objects, no storage, no
   direct requests. Artifacts are agent output, so this is a channel to the agent that wrote them, not
   a second API surface. */
export const ARTIFACT_INPUT_META = "aviary-input";
export const ARTIFACT_TEXT_MAX = 4000;

/** Does the document ask to talk back? A meta marker, with its attributes in either order. */
export function hasArtifactInput(html: string): boolean {
  const named = new RegExp(`\\bname\\s*=\\s*["']${ARTIFACT_INPUT_META}["']`, "i");
  const metas = html.match(/<meta\b[^>]*>/gi) ?? [];
  return metas.some((tag) => named.test(tag) && /\bcontent\s*=\s*["']1["']/i.test(tag));
}

/** The text of a `send` message from an artifact frame, or nothing. The window is the last validator. */
export function artifactSendFrom(data: unknown): string | undefined {
  if (!data || typeof data !== "object" || Array.isArray(data)) return undefined;
  const value = data as Record<string, unknown>;
  if (value.aviary !== 1 || value.type !== "send") return undefined;
  if (typeof value.text !== "string") return undefined;
  const text = value.text.trim();
  if (!text || text.length > ARTIFACT_TEXT_MAX) return undefined;
  return text;
}

/** The helper an opted-in artifact calls; injected before the document's own scripts. */
export function artifactBridgeScript(): string {
  return (
    `<script data-aviary-bridge>(function(){` +
    `if(window.aviaryContent)return;` +
    `window.aviaryContent={send:function(text){` +
    `try{parent.postMessage({aviary:1,type:"send",text:String(text==null?"":text)},"*");}catch(e){}` +
    `}};` +
    `})();</script>`
  );
}

/** Put the helper before the artifact's own head, so the page can call it from its first script. */
export function withArtifactBridge(html: string): string {
  const tag = artifactBridgeScript();
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (match) => `${match}${tag}`);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (match) => `${match}<head>${tag}</head>`);
  return `${tag}${html}`;
}
