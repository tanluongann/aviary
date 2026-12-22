// Shared access & interests pieces: one participant identity, one pair popover editor, and the small
// policy readers the agent/user details slices and the full matrix both use. The same click-a-row or
// click-a-cell popover edits either surface, so neither keeps its own cell logic.

import { useEffect, useLayoutEffect, useReducer, useRef, useState, type ReactNode } from "react";
import type { A2AConsole, A2APolicy, A2APolicyPatch, A2ASharingCell } from "../types";
import { patchA2APolicy } from "../lib/admin";
import { Avatar } from "../ui/Avatar";
import { InlineNotice } from "../ui/Feedback";
import { IconButton } from "../ui/primitives";
import { Switch } from "../ui/Switch";
import { AdminBadge, AdminField } from "./AdminUI";

export type AccessKind = "agent" | "human";

export interface AccessParticipant {
  kind: AccessKind;
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
}

export interface AccessPair {
  from: AccessParticipant;
  to: AccessParticipant;
}

export interface AccessEditorTarget {
  pair: AccessPair;
  anchor: DOMRect;
}

const splitList = (value: string): string[] =>
  value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

const listText = (value: unknown): string =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : "";

const sameList = (left: string[], right: string[]) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

export const pairKey = (pair: AccessPair): string =>
  `${pair.from.kind}:${pair.from.id}>${pair.to.kind}:${pair.to.id}`;

export function findAccessCell(
  policy: A2APolicy,
  from: AccessParticipant,
  to: AccessParticipant,
): A2ASharingCell | undefined {
  return policy.sharingMatrix.cells.find((cell) => {
    if (from.kind === "human" ? cell.from_user !== from.id : cell.from_agent !== from.id) return false;
    if (to.kind === "human") return cell.to?.user === to.id && !cell.to?.agent;
    return cell.to?.agent === to.id;
  });
}

function wantsFromOf(entry: unknown): Record<string, string[]> {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return {};
  const raw = (entry as Record<string, unknown>).wantsFrom;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      out[id] = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    }
  }
  return out;
}

export function accessTopics(policy: A2APolicy, fromId: string, toId: string): string[] {
  return wantsFromOf(policy.interests?.[fromId])[toId] ?? [];
}

/**
 * Why a line from an agent to a person would still be refused with the edge in place: the server
 * knows; both the slices and the matrix show the same note.
 */
export function heldNoReadGrant(
  matrix: A2AConsole["matrix"] | undefined,
  from: AccessParticipant,
  to: AccessParticipant,
): boolean {
  if (from.kind !== "agent" || to.kind !== "human") return false;
  const cell = matrix?.rows
    .find((row) => row.from === from.id && (row.fromKind ?? "agent") === from.kind)
    ?.cells.find((entry) => entry.to === to.id && (entry.toKind ?? "agent") === to.kind);
  return Boolean(cell?.outbound && cell.reason === "no_read_grant");
}

/** The standard identity block used by slices, popover headers and the matrix header columns/rows. */
export function AccessIdentity({
  participant,
  compact = false,
  children,
}: {
  participant: AccessParticipant;
  compact?: boolean;
  children?: ReactNode;
}) {
  const name = participant.name || participant.id;
  return (
    <span className={`a2a-identity is-${participant.kind}${compact ? " is-compact" : ""}`}>
      <span className="avatar-wrap">
        <Avatar
          name={name}
          seed={participant.id}
          hue={participant.kind === "agent" ? participant.hue : undefined}
          image={participant.avatar}
          testId={`avatar-${participant.kind}-${participant.id}`}
        />
      </span>
      <span className="a2a-identity-text">
        <span className="a2a-identity-head">
          <span className="a2a-identity-name">{name}</span>
          <AdminBadge tone={participant.kind}>{participant.kind}</AdminBadge>
          {!compact && participant.id !== name && <span className="a2a-identity-id">{participant.id}</span>}
        </span>
        {children}
      </span>
    </span>
  );
}

/**
 * The one pair editor: access toggle and expected-topics input with auto-save, anchored as a popover
 * next to the row or matrix cell that opened it. Access toggles apply immediately; topics save after
 * a short pause or on blur/Enter; both are targeted PATCHes serialized so quick toggles both land.
 */
function AccessDirectionEditor({
  from,
  to,
  policy,
  matrix,
  queuePatch,
  resetTick,
  primary = false,
}: {
  from: AccessParticipant;
  to: AccessParticipant;
  policy: A2APolicy;
  matrix?: A2AConsole["matrix"];
  queuePatch: (patch: A2APolicyPatch, done: string) => void;
  resetTick: number;
  primary?: boolean;
}) {
  const [, repaint] = useReducer((tick: number) => tick + 1, 0);
  const accessIntentRef = useRef<boolean | undefined>(undefined);
  const policyRef = useRef(policy);
  const [topicsDraft, setTopicsDraft] = useState(() => listText(accessTopics(policy, to.id, from.id)));
  const pendingTextRef = useRef<string | undefined>(undefined);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    policyRef.current = policy;
  }, [policy]);

  useEffect(() => {
    if (resetTick === 0) return;
    accessIntentRef.current = undefined;
    repaint();
    setTopicsDraft(listText(accessTopics(policyRef.current, to.id, from.id)));
  }, [resetTick]);

  const serverAccess = Boolean(findAccessCell(policy, from, to));
  const access = accessIntentRef.current ?? serverAccess;

  const toggleAccess = (next: boolean) => {
    if (next === access) return;
    accessIntentRef.current = next;
    repaint();
    queuePatch(
      {
        cells: [
          {
            from: { kind: from.kind, id: from.id },
            to: { kind: to.kind, id: to.id },
            access: next,
          },
        ],
      },
      next ? "access saved" : "access removed",
    );
  };

  const flushTopics = () => {
    if (timerRef.current !== undefined) {
      clearTimeout(timerRef.current);
      timerRef.current = undefined;
    }
    const pending = pendingTextRef.current;
    pendingTextRef.current = undefined;
    if (pending === undefined) return;
    const list = splitList(pending);
    // This field is what `to` expects from `from`, stored under the expecter's id.
    const current = accessTopics(policyRef.current, to.id, from.id);
    if (sameList(list, current)) return;
    queuePatch(
      {
        cells: [
          {
            from: { kind: to.kind, id: to.id },
            to: { kind: from.kind, id: from.id },
            interests: list,
          },
        ],
      },
      "interests saved",
    );
  };
  const flushRef = useRef(flushTopics);
  flushRef.current = flushTopics;

  const scheduleTopics = (text: string) => {
    pendingTextRef.current = text;
    if (timerRef.current !== undefined) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => {
      timerRef.current = undefined;
      flushTopics();
    }, 400);
  };

  useEffect(
    () => () => {
      flushRef.current();
    },
    [],
  );

  const held = heldNoReadGrant(matrix, from, to);
  const accessId = `a2a-cell-access-${from.kind}-${from.id}-${to.kind}-${to.id}`;
  const inputId = `a2a-interest-topics-${from.kind}-${from.id}-${to.kind}-${to.id}`;

  return (
    <section
      className="a2a-direction"
      data-testid={`a2a-direction-${from.kind}-${from.id}-${to.kind}-${to.id}`}
    >
      <div className="a2a-direction-head">
        <span className="a2a-editor-people">
          <AccessIdentity participant={from} compact />
          <span className="a2a-editor-arrow" aria-hidden="true">→</span>
          <AccessIdentity participant={to} compact />
        </span>
      </div>
      <Switch
        id={accessId}
        className="people-check"
        checked={access}
        onChange={toggleAccess}
        testId={primary ? "cell-enabled" : "cell-enabled-reverse"}
      >
        allow {from.id} to message {to.id}
      </Switch>
      {held && (
        <p className="settings-hint" data-testid={primary ? "cell-held" : "cell-held-reverse"}>
          {to.id} cannot read {from.id}; grant access under Users.
        </p>
      )}
      <AdminField label={`${to.id} expects from ${from.id}`} htmlFor={inputId}>
        <input
          id={inputId}
          value={topicsDraft}
          onChange={(event) => {
            const value = event.target.value;
            setTopicsDraft(value);
            scheduleTopics(value);
          }}
          onBlur={flushTopics}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              flushTopics();
            }
          }}
          placeholder="design, avatars"
          data-testid={primary ? "interest-topics" : "interest-topics-reverse"}
        />
      </AdminField>
    </section>
  );
}

/**
 * The one pair editor: both directed settings in one popover, each with its own allow toggle and
 * expectation input. Access toggles apply immediately; topics save after a short pause or on
 * blur/Enter; both are targeted PATCHes serialized so quick edits both land.
 */
export function AccessPairPopover({
  target,
  policy,
  matrix,
  onPolicy,
  onClose,
}: {
  target: AccessEditorTarget;
  policy: A2APolicy;
  matrix?: A2AConsole["matrix"];
  onPolicy: (policy: A2APolicy) => void;
  onClose: () => void;
}) {
  const { pair, anchor } = target;
  const [serverPolicy, setServerPolicy] = useState(policy);
  const policyRef = useRef(policy);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [resetTick, setResetTick] = useState(0);
  const chainRef = useRef<Promise<void>>(Promise.resolve());
  const seqRef = useRef(0);
  const popoverRef = useRef<HTMLDivElement>(null);
  const aliveRef = useRef(true);
  const [position, setPosition] = useState<{ left: number; top: number; ready: boolean }>({
    left: 0,
    top: 0,
    ready: false,
  });

  useEffect(() => {
    if (policy === policyRef.current) return;
    policyRef.current = policy;
    setServerPolicy(policy);
  }, [policy]);

  useEffect(() => {
    aliveRef.current = true;
    return () => {
      aliveRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    const place = () => {
      const el = popoverRef.current;
      if (!el) return;
      const box = el.getBoundingClientRect();
      const width = box.width || 360;
      const height = box.height || 360;
      const viewportW = typeof window !== "undefined" ? window.innerWidth : 1280;
      const viewportH = typeof window !== "undefined" ? window.innerHeight : 800;
      const bottom = anchor.bottom ?? anchor.top + anchor.height;
      const left = Math.min(Math.max(anchor.left + anchor.width / 2 - width / 2, 8), Math.max(8, viewportW - width - 8));
      let top = bottom + 8;
      if (top + height > viewportH - 8) top = Math.max(8, anchor.top - height - 8);
      setPosition({ left, top, ready: true });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [anchor, pair.from.id, pair.to.id]);

  const queuePatch = (patch: A2APolicyPatch, done: string) => {
    const seq = ++seqRef.current;
    chainRef.current = chainRef.current.then(async () => {
      try {
        const saved = await patchA2APolicy(patch);
        if (saved?.policy) {
          policyRef.current = saved.policy;
          if (aliveRef.current) setServerPolicy(saved.policy);
          onPolicy(saved.policy);
        }
        if (seq === seqRef.current && aliveRef.current) {
          setError(undefined);
          setNotice(done);
        }
      } catch (cause) {
        if (seq === seqRef.current && aliveRef.current) {
          setNotice(undefined);
          setError(String((cause as Error)?.message ?? cause));
          setResetTick((tick) => tick + 1);
        }
      }
    });
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    const onDown = (event: PointerEvent | MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("mousedown", onDown, true);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("mousedown", onDown, true);
    };
  }, [onClose]);

  return (
    <div
      ref={popoverRef}
      className="a2a-popover a2a-cell-editor"
      role="dialog"
      aria-label={`edit access between ${pair.from.id} and ${pair.to.id}`}
      data-testid="cell-editor"
      style={{ left: position.left, top: position.top, visibility: position.ready ? "visible" : "hidden" }}
    >
      <header className="a2a-editor-head is-minimal">
        <IconButton
          icon="close"
          label="close cell editor"
          size={28}
          iconSize={14}
          onClick={onClose}
          className="a2a-editor-close"
        />
      </header>
      {error && <InlineNotice tone="danger">{error}</InlineNotice>}
      {notice && <p className="settings-hint a2a-popover-status">{notice}</p>}
      <div className="a2a-editor-panel">
        <AccessDirectionEditor
          from={pair.from}
          to={pair.to}
          policy={serverPolicy}
          matrix={matrix}
          queuePatch={queuePatch}
          resetTick={resetTick}
          primary
        />
        <AccessDirectionEditor
          from={pair.to}
          to={pair.from}
          policy={serverPolicy}
          matrix={matrix}
          queuePatch={queuePatch}
          resetTick={resetTick}
        />
      </div>
    </div>
  );
}
