// The content panel: one surface for what a session produced or the human opened — a pushed payload,
// a website, a picture, a Markdown document. On a wide window it is a resizable column beside the
// reading pane; below the wide breakpoint the same component is a full-height sheet with one history
// entry, so the back gesture closes it instead of leaving the app.

import { useCallback, useEffect, useRef, useState, type ComponentProps, type DragEvent as ReactDragEvent, type FormEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type WheelEvent as ReactWheelEvent } from "react";
import type { ContentTab } from "../lib/content";
import { tabFromUrl } from "../lib/content";
import { tabSource } from "../lib/transfer";
import { droppedFiles, fileDragProps, isFileDrag } from "../lib/drag";
import { PANEL_DEFAULT, PANEL_MAX, PANEL_MIN } from "../lib/useAppearance";
import { Icon } from "../ui/Icon";
import { Button } from "../ui/primitives";
import { ContentBody } from "./ContentBody";
import { ContentHome } from "./ContentHome";
import { ContentIcon } from "./ContentIcon";
import { PaneResizer } from "./PaneResizer";
import { DownloadButton, ShareButton } from "./Transfer";
import { canCopyImages, copyImageToClipboard, copyText } from "../lib/clipboard";
import { ContextMenu, useContextMenu, copyableLink, elementText, openFrameContextMenu, selectedTextWithin, type ContextMenuItem } from "./ContextMenu";

export function ContentPanel({
  tabs,
  activeId,
  title,
  docked,
  width,
  max = PANEL_MAX,
  motion = "idle",
  home,
  homeActive = false,
  onHome,
  onActivate,
  onCloseTab,
  onCloseTabs,
  onOpen,
  onClose,
  onResize,
  onArtifactSend,
  onDropFiles,
  running = false,
}: {
  tabs: ContentTab[];
  activeId?: string;
  /** the session's title, for the dialog's accessible name */
  title: string;
  /** a column beside the reading pane (wide) or a sheet over it (narrow) */
  docked: boolean;
  width: number;
  /** the widest this window's layout can give the docked panel (defaults to the stored ceiling) */
  max?: number;
  /** the sheet's push state; docked panels ignore it */
  motion?: "idle" | "entering" | "leaving";
  /** the current conversation and its owner, for the home tab — a harness session with its agent or a self session (note) */
  home?: ComponentProps<typeof ContentHome>;
  /** the home tab was chosen; a content tab otherwise */
  homeActive?: boolean;
  onHome?: () => void;
  onActivate: (id: string) => void;
  onCloseTab: (id: string) => void;
  /** close several tabs as one action; falls back to one onCloseTab per id */
  onCloseTabs?: (ids: string[]) => void;
  onOpen: (tab: ContentTab) => void;
  onClose: () => void;
  onResize: (width: number) => void;
  /** an opted-in artifact's line, as this session's reader; absent means it cannot be sent */
  onArtifactSend?: (text: string) => boolean;
  /** files dropped from Finder/Explorer open as local preview tabs; absent disables the drop target */
  onDropFiles?: (files: File[]) => void;
  /** the session has a turn running, for an interactive artifact's controls */
  running?: boolean;
}) {
  const panel = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);
  const tabsRow = useRef<HTMLDivElement>(null);
  const urlInput = useRef<HTMLInputElement>(null);
  const newTabButton = useRef<HTMLButtonElement>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlValue, setUrlValue] = useState("");
  const [urlError, setUrlError] = useState<string>();
  const [fileDrag, setFileDrag] = useState(false);
  const [tabEdges, setTabEdges] = useState({ left: false, right: false });
  const restoreTabFocus = useRef(false);
  const contextMenu = useContextMenu();
  /** Which edges of the tab strip hide more tabs, so a scrolling strip fades where it continues. */
  const syncTabEdges = useCallback(() => {
    const element = tabsRow.current;
    if (!element) return;
    const left = element.scrollLeft > 1;
    const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 1;
    setTabEdges((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  useEffect(() => {
    const onFrameMessage = (event: MessageEvent) => {
      if (event.origin !== "null" || !panel.current) return;
      const frame = [...panel.current.querySelectorAll("iframe")].find((item) => item.contentWindow === event.source);
      if (frame) openFrameContextMenu(frame, event.data, contextMenu.open);
    };
    window.addEventListener("message", onFrameMessage);
    return () => window.removeEventListener("message", onFrameMessage);
  }, [contextMenu.open]);
  const onDragOver = (event: ReactDragEvent<HTMLElement>) => {
    if (!onDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
    if (!fileDrag) setFileDrag(true);
  };
  const onDragLeave = (event: ReactDragEvent<HTMLElement>) => {
    if (!onDropFiles || !isFileDrag(event)) return;
    const next = event.relatedTarget as Node | null;
    if (next && event.currentTarget.contains(next)) return;
    setFileDrag(false);
  };
  const onDrop = (event: ReactDragEvent<HTMLElement>) => {
    if (!onDropFiles || !isFileDrag(event)) return;
    event.preventDefault();
    event.stopPropagation();
    setFileDrag(false);
    const files = droppedFiles(event);
    if (files.length) onDropFiles(files);
  };

  const onContentContextMenu = (event: ReactMouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const image = target.closest("img") as HTMLImageElement | null;
    if (image && !image.closest(".avatar, .avatar-wrap")) {
      if (!canCopyImages()) return;
      const urls = [
        image.getAttribute("data-copy-image"),
        image.getAttribute("data-copy-fallback"),
        image.currentSrc,
        image.src,
      ].filter((value): value is string => Boolean(value));
      const link = image.getAttribute("data-copy-link");
      const menu: ContextMenuItem[] = [
        {
          label: "Copy image",
          onSelect: () => copyImageToClipboard({ urls, element: image }),
          testId: "content-context-copy-image",
        },
      ];
      if (link) {
        menu.push({
          label: "Copy image address",
          onSelect: () => copyText(copyableLink(link)),
          testId: "content-context-copy-image-link",
        });
      }
      contextMenu.open(event, menu);
      return;
    }
    const selection = selectedTextWithin(event.currentTarget);
    const link = target.closest("a") as HTMLAnchorElement | null;
    const doc = target.closest(".content-doc, .content-code");
    const urlText = target.closest(".content-url-text");
    const menu: ContextMenuItem[] = [];
    if (selection) {
      menu.push({ label: "Copy", onSelect: () => copyText(selection), testId: "content-context-copy-selection" });
    }
    if (link?.href) {
      menu.push({ label: "Copy link address", onSelect: () => copyText(link.href), testId: "content-context-copy-link" });
    }
    const documentText = elementText(doc);
    if (documentText) {
      menu.push({ label: "Copy document", onSelect: () => copyText(documentText), testId: "content-context-copy-document" });
    }
    if (urlText) {
      const value = elementText(urlText);
      if (value) {
        menu.push({ label: "Copy address", onSelect: () => copyText(value), testId: "content-context-copy-address" });
      }
    }
    if (!link && active?.url && target.closest(".content-video, .content-audio, .content-pdf, .content-file")) {
      menu.push({
        label: "Copy link address",
        onSelect: () => copyText(copyableLink(active.url!)),
        testId: "content-context-copy-link",
      });
    }
    if (menu.length > 0) contextMenu.open(event, menu);
  };

  const selected = activeId ? tabs.find((tab) => tab.id === activeId) : undefined;
  // `homeActive` is the explicit home selection; without it an unselected panel falls back to the
  // first document (a bare ContentPanel in tests) and App always passes one or the other.
  const active = selected ?? (homeActive ? undefined : tabs[0]);
  const activeIndex = active ? tabs.indexOf(active) : -1;
  const activeSource = active ? tabSource(active) : undefined;
  const homeTabRef = useRef<HTMLButtonElement>(null);
  const hasHome = Boolean(home);
  // a panel with nothing open lands on home; an open document keeps the tab it had
  const showHome = hasHome && (homeActive || !active);

  // a sheet opens as a dialog: focus its document, not the chat behind it
  useEffect(() => {
    if (docked) return;
    ((showHome ? homeTabRef : activeTab).current ?? closeButton.current)?.focus();
  }, [docked]);

  // and the active tab is kept visible in a strip that can scroll sideways
  useEffect(() => {
    const element = activeTab.current;
    if (element && typeof element.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    syncTabEdges();
  }, [active?.id, syncTabEdges]);

  // the strip's fade edges follow its layout and the tabs it holds
  useEffect(() => {
    syncTabEdges();
  }, [tabs.length, hasHome, showHome, syncTabEdges]);
  useEffect(() => {
    const element = tabsRow.current;
    if (!element || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(syncTabEdges);
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasHome, syncTabEdges]);

  useEffect(() => {
    if (urlOpen) urlInput.current?.focus();
  }, [urlOpen]);

  const submitUrl = (event: FormEvent) => {
    event.preventDefault();
    const tab = tabFromUrl(urlValue);
    if (!tab) {
      setUrlError("only http(s) URLs can be opened here");
      return;
    }
    onOpen(tab);
    setUrlOpen(false);
    setUrlValue("");
    setUrlError(undefined);
  };

  /** Leave the URL field and give focus back to its +, rather than losing it to the document. */
  const closeUrlEntry = () => {
    setUrlOpen(false);
    setUrlValue("");
    setUrlError(undefined);
    newTabButton.current?.focus();
  };

  /** Arrow keys move through the tabs, as a tablist expects; the active tab is the only tab stop. */
  const onTabKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const total = tabs.length + (hasHome ? 1 : 0);
    if (total === 0) return;
    const current = hasHome ? (index < 0 ? 0 : index + 1) : index;
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? total - 1
          : event.key === "ArrowRight"
            ? (current + 1) % total
            : (current - 1 + total) % total;
    if (hasHome && next === 0) {
      onHome?.();
      homeTabRef.current?.focus();
      return;
    }
    const tabIndex = hasHome ? next - 1 : next;
    onActivate(tabs[tabIndex].id);
    document.getElementById(`content-tab-${tabIndex}`)?.focus();
  };

  /** Closing the selected tab hands focus to the tab that takes its place (or home). */
  const closeOne = (id: string) => {
    if (!showHome && active?.id === id) restoreTabFocus.current = true;
    onCloseTab(id);
  };
  const closeMany = (ids: string[]) => {
    if (ids.length === 0) return;
    if (!showHome && active && ids.includes(active.id)) restoreTabFocus.current = true;
    if (onCloseTabs) onCloseTabs(ids);
    else for (const id of ids) onCloseTab(id);
  };

  /** Right-click on a tab: the standard close menu (home is never closable itself). */
  const onTabContextMenu = (event: ReactMouseEvent, tab?: ContentTab) => {
    const items: ContextMenuItem[] = [];
    if (tab) {
      items.push({ label: "Close", onSelect: () => closeOne(tab.id), testId: "content-tab-menu-close" });
      const others = tabs.filter((item) => item.id !== tab.id).map((item) => item.id);
      if (others.length > 0) {
        items.push({
          label: "Close other tabs",
          onSelect: () => closeMany(others),
          testId: "content-tab-menu-close-others",
        });
      }
    }
    if (tabs.length > 0) {
      items.push({
        label: "Close all tabs",
        onSelect: () => closeMany(tabs.map((item) => item.id)),
        testId: "content-tab-menu-close-all",
      });
    }
    if (items.length === 0) {
      event.preventDefault();
      return;
    }
    contextMenu.open(event, items);
  };

  /** A vertical wheel over an overflowing strip scrolls it sideways, as a tab strip should. */
  const onTabsWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    const element = tabsRow.current;
    if (!element || element.scrollWidth <= element.clientWidth) return;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    element.scrollLeft += event.deltaY;
  };

  useEffect(() => {
    if (!restoreTabFocus.current) return;
    restoreTabFocus.current = false;
    if (showHome) homeTabRef.current?.focus();
    else activeTab.current?.focus();
  }, [active?.id, showHome]);

  /** The sheet is modal: Escape closes it and Tab cycles inside it. The docked panel is not modal. */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (docked || event.key !== "Tab") return;
    const focusable = panel.current?.querySelectorAll<HTMLElement>(
      'button:not([disabled]):not([tabindex="-1"]), [href], input:not([disabled]), iframe, [tabindex]:not([tabindex="-1"])',
    );
    if (!focusable || focusable.length === 0) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <section
      ref={panel}
      id="content-panel"
      data-testid="content-panel"
      className={`content-panel ${docked ? "is-docked" : `is-sheet${motion === "entering" ? " is-sliding-in" : motion === "leaving" ? " is-sliding-out" : ""}`}${fileDrag ? " is-file-drag" : ""}`}
      role={docked ? "region" : "dialog"}
      aria-modal={docked ? undefined : true}
      aria-hidden={motion === "leaving" ? true : undefined}
      aria-label={`content — ${title || "session"}`}
      onKeyDown={onKeyDown}
      onDragOver={onDropFiles ? onDragOver : undefined}
      onDragLeave={onDropFiles ? onDragLeave : undefined}
      onDrop={onDropFiles ? onDrop : undefined}
    >
      {fileDrag && (
        <div className="content-drop" role="status">
          <Icon name="file" size={18} />
          <span>drop files to open</span>
        </div>
      )}
      {docked && (
        <PaneResizer
          side="panel"
          width={width}
          onChange={onResize}
          min={PANEL_MIN}
          max={max}
          defaultValue={PANEL_DEFAULT}
          label="resize the content panel"
          testId="content-resizer"
        />
      )}
      <div className="content-head">
        {(tabs.length > 0 || hasHome) && (
          <div
            ref={tabsRow}
            className={`content-tabs${tabEdges.left ? " has-scroll-left" : ""}${tabEdges.right ? " has-scroll-right" : ""}`}
            role="tablist"
            aria-label="content tabs"
            onScroll={syncTabEdges}
            onWheel={onTabsWheel}
          >
            {hasHome && (
              <span className={`content-tab content-tab-home${showHome ? " is-active" : ""}`} role="presentation">
                <button
                  ref={showHome ? homeTabRef : undefined}
                  type="button"
                  role="tab"
                  id="content-tab-home"
                  className="content-tab-btn"
                  aria-selected={showHome}
                  aria-controls={showHome ? "content-tabpanel-home" : undefined}
                  tabIndex={showHome ? 0 : -1}
                  title="home"
                  onClick={() => onHome?.()}
                  onKeyDown={(event) => onTabKeyDown(event, -1)}
                  onContextMenu={(event) => onTabContextMenu(event)}
                  data-testid="content-tab-home"
                >
                  <span className="content-tab-content">
                    <Icon name="home" size={15} />
                    <span className="content-tab-label">home</span>
                  </span>
                </button>
              </span>
            )}
            {tabs.map((tab, index) => (
              <span key={tab.id} className={`content-tab${!showHome && tab.id === active?.id ? " is-active" : ""}`} role="presentation">
                <button
                  ref={!showHome && tab.id === active?.id ? activeTab : undefined}
                  type="button"
                  role="tab"
                  id={`content-tab-${index}`}
                  className="content-tab-btn"
                  aria-selected={!showHome && tab.id === active?.id}
                  aria-controls={!showHome && tab.id === active?.id ? `content-tabpanel-${index}` : undefined}
                  tabIndex={!showHome && tab.id === active?.id ? 0 : -1}
                  title={tab.title}
                  onClick={() => onActivate(tab.id)}
                  onKeyDown={(event) => onTabKeyDown(event, index)}
                  onAuxClick={(event) => {
                    // middle-click closes the document, as a browser tab does
                    if (event.button !== 1) return;
                    event.preventDefault();
                    event.stopPropagation();
                    closeOne(tab.id);
                  }}
                  onContextMenu={(event) => onTabContextMenu(event, tab)}
                  data-testid={`content-tab-${tab.id}`}
                  {...fileDragProps(tabSource(tab))}
                >
                  <span className="content-tab-content">
                    <ContentIcon kind={tab.kind} size={16} />
                    <span className="content-tab-label">{tab.title}</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="content-tab-close"
                  aria-label={`close ${tab.title}`}
                  title={`close ${tab.title}`}
                  onClick={() => closeOne(tab.id)}
                  data-testid={`content-tab-close-${tab.id}`}
                >
                  <Icon name="close" size={12} />
                </button>
              </span>
            ))}
          </div>
        )}
        <button
          ref={newTabButton}
          type="button"
          className="content-action content-new"
          aria-label="open a URL"
          title="open a URL"
          aria-expanded={urlOpen}
          aria-controls={urlOpen ? "content-url-form" : undefined}
          onClick={() => {
            setUrlOpen((open) => !open);
            setUrlError(undefined);
          }}
          data-testid="content-url-open"
        >
          <Icon name="plus" size={16} />
        </button>
        <span className="content-actions">
          {active && activeSource && (
            <>
              <DownloadButton source={activeSource} title={active.title} className="content-action" size={16} testId="content-download" />
              <ShareButton source={activeSource} title={active.title} className="content-action" size={16} testId="content-share" />
            </>
          )}
          {!docked && (
            <button
              ref={closeButton}
              type="button"
              className="content-action"
              aria-label="close content"
              title="close the panel — open tabs stay"
              onClick={onClose}
              data-testid="content-close"
            >
              <Icon name="close" size={16} />
            </button>
          )}
        </span>
      </div>
      {urlOpen && (
        <div
          className="content-url-entry"
          onKeyDown={(event) => {
            // Escape leaves the URL field, not the whole panel (the sheet's Escape stays for closing it)
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeUrlEntry();
          }}
        >
          <form id="content-url-form" className="content-url-form" onSubmit={submitUrl}>
            <input
              ref={urlInput}
              className="content-url-input"
              aria-label="content URL"
              placeholder="https://…"
              value={urlValue}
              onChange={(event) => {
                setUrlValue(event.target.value);
                setUrlError(undefined);
              }}
              inputMode="url"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
            <Button type="submit" variant="primary">
              open
            </Button>
            <Button variant="quiet" onClick={() => closeUrlEntry()}>
              cancel
            </Button>
          </form>
          {urlError && (
            <p className="content-url-error" role="alert">
              {urlError}
            </p>
          )}
        </div>
      )}
      <div className="content-body" onContextMenu={onContentContextMenu}>
        {showHome && home ? (
          <div
            role="tabpanel"
            id="content-tabpanel-home"
            aria-labelledby="content-tab-home"
            className="content-tabpanel"
            tabIndex={0}
          >
            <ContentHome {...home} />
          </div>
        ) : active ? (
          <div
            role="tabpanel"
            id={`content-tabpanel-${activeIndex}`}
            aria-labelledby={`content-tab-${activeIndex}`}
            className="content-tabpanel"
            tabIndex={0}
          >
            <ContentBody
              tab={active}
              onOpenLink={(url) => {
                const tab = tabFromUrl(url);
                if (tab) onOpen(tab);
              }}
              onArtifactSend={onArtifactSend}
              running={running}
            />
          </div>
        ) : (
          <div className="content-empty">
            <p>nothing open — open a picture, payload, link or file from the conversation, or add a URL above.</p>
          </div>
        )}
      </div>
      {contextMenu.menu && <ContextMenu menu={contextMenu.menu} onClose={contextMenu.close} />}
    </section>
  );
}
