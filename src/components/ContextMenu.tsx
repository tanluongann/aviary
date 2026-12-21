// One right-click menu for the transcript and the content panel. It is rendered in a body portal so
// a panel's overflow can never clip it; the first item takes focus, arrow keys move, Escape or any
// outside press closes, and the position clamps inside the window.

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { canCopyImages, copyImageToClipboard, copyText } from "../lib/clipboard";

export interface ContextMenuItem {
  label: string;
  onSelect: () => void | Promise<unknown>;
  disabled?: boolean;
  testId?: string;
}

export interface ContextMenuRequest {
  x: number;
  y: number;
  items: ContextMenuItem[];
}

interface OpenEvent {
  clientX: number;
  clientY: number;
  preventDefault: () => void;
  stopPropagation: () => void;
}

export function useContextMenu() {
  const [menu, setMenu] = useState<ContextMenuRequest | null>(null);
  const close = useCallback(() => setMenu(null), []);
  const open = useCallback((event: OpenEvent, items: ContextMenuItem[]) => {
    if (items.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    setMenu({ x: event.clientX, y: event.clientY, items });
  }, []);
  return { menu, open, close };
}

/** Turn a sandboxed frame's context report into the same menu, positioned at the frame's screen point. */
export function openFrameContextMenu(
  frame: HTMLIFrameElement,
  data: unknown,
  open: (event: OpenEvent, items: ContextMenuItem[]) => void,
): boolean {
  if (!data || typeof data !== "object" || Array.isArray(data)) return false;
  const value = data as Record<string, unknown>;
  if (value.aviary !== 1) return false;
  const type = value.type;
  if (type !== "context-image" && type !== "context-text") return false;
  const rect = frame.getBoundingClientRect();
  const clamp = (point: unknown, size: number) => Math.min(Math.max(Number(point) || 0, 0), Math.max(0, size));
  const point = {
    clientX: rect.left + clamp(value.x, rect.width),
    clientY: rect.top + clamp(value.y, rect.height),
    preventDefault() {},
    stopPropagation() {},
  };
  const items: ContextMenuItem[] = [];
  if (type === "context-image") {
    const url = typeof value.url === "string" ? value.url : "";
    if (!url) return true;
    if (canCopyImages()) {
      items.push({
        label: "Copy image",
        onSelect: () => copyImageToClipboard({ urls: [url] }),
        testId: "context-copy-image",
      });
    }
    items.push({
      label: "Copy image address",
      onSelect: () => copyText(copyableLink(url)),
      testId: "context-copy-image-link",
    });
  } else {
    const selection = typeof value.selection === "string" ? value.selection : "";
    const link = typeof value.link === "string" ? value.link : "";
    const text = typeof value.text === "string" ? value.text : "";
    if (selection) items.push({ label: "Copy", onSelect: () => copyText(selection), testId: "context-copy-selection" });
    if (link) items.push({ label: "Copy link address", onSelect: () => copyText(link), testId: "context-copy-link" });
    if (text) items.push({ label: "Copy document", onSelect: () => copyText(text), testId: "context-copy-text" });
  }
  if (items.length > 0) open(point, items);
  return true;
}

export function ContextMenu({ menu, onClose }: { menu: ContextMenuRequest; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const rect = element.getBoundingClientRect();
    const margin = 8;
    const maxX = typeof window !== "undefined" ? window.innerWidth - rect.width - margin : menu.x;
    const maxY = typeof window !== "undefined" ? window.innerHeight - rect.height - margin : menu.y;
    element.style.left = `${Math.max(margin, Math.min(menu.x, maxX))}px`;
    element.style.top = `${Math.max(margin, Math.min(menu.y, maxY))}px`;
    const first = element.querySelector<HTMLButtonElement>('[role="menuitem"]:not(:disabled)');
    first?.focus({ preventScroll: true });
  }, [menu]);

  useEffect(() => {
    const onPointer = (event: PointerEvent) => {
      if (ref.current && event.target instanceof Node && ref.current.contains(event.target)) return;
      onClose();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    document.addEventListener("pointerdown", onPointer, true);
    document.addEventListener("keydown", onKey);
    document.addEventListener("scroll", onClose, true);
    window.addEventListener("blur", onClose);
    window.addEventListener("resize", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("scroll", onClose, true);
      window.removeEventListener("blur", onClose);
      window.removeEventListener("resize", onClose);
    };
  }, [onClose]);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp" && event.key !== "Home" && event.key !== "End") return;
    event.preventDefault();
    const buttons = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]:not(:disabled)') ?? [])];
    if (buttons.length === 0) return;
    const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : event.key === "ArrowDown"
            ? (current + 1) % buttons.length
            : (current - 1 + buttons.length) % buttons.length;
    buttons[next]?.focus();
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div
      ref={ref}
      className="context-menu"
      role="menu"
      aria-label="context menu"
      data-testid="context-menu"
      style={{ left: menu.x, top: menu.y }}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={onKeyDown}
    >
      {menu.items.map((item, index) => (
        <button
          key={`${item.label}-${index}`}
          type="button"
          role="menuitem"
          className="context-menu-item"
          disabled={item.disabled}
          data-testid={item.testId}
          onClick={() => {
            onClose();
            void item.onSelect();
          }}
        >
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}

/** The text a browser would copy from a rendered element. */
export function elementText(element: Element | null | undefined): string {
  if (!element) return "";
  const html = element as HTMLElement;
  return (typeof html.innerText === "string" ? html.innerText : html.textContent ?? "").trim();
}

/** A selection only counts when it lives inside the surface that was right-clicked. */
export function selectedTextWithin(container: Element): string {
  if (typeof window === "undefined" || typeof window.getSelection !== "function") return "";
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return "";
  const anchor = selection.anchorNode;
  if (anchor && !container.contains(anchor)) return "";
  return selection.toString().trim();
}

/** An http(s) address for the clipboard; relative bridge paths become absolute, inline URLs stay. */
export function copyableLink(raw: string): string {
  try {
    const url = new URL(raw, typeof window !== "undefined" ? window.location.href : "https://aviary.invalid/");
    if (url.protocol === "http:" || url.protocol === "https:") return url.toString();
  } catch {
    /* fall through to the literal value */
  }
  return raw;
}
