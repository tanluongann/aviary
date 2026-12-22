// The communication matrix (agents and humans): one cell per ordered pair (row → column). Access is
// a yes/no edge — switching it on is the admin's approval — and interests are the topics the row expects
// from the column for proactive sharing. Clicking a cell opens the shared pair popover editor; the
// channel and never-share fields keep the same auto-save mechanism. Each edit is a targeted PATCH the
// server applies to the stored policy, so the window holds no cell logic of its own.

import { useCallback, useEffect, useRef, useState, type MouseEvent } from "react";
import type { A2AConsole, A2APolicy, A2APolicyPatch } from "../types";
import { getA2AConsole, patchA2APolicy } from "../lib/admin";
import { Switch } from "../ui/Switch";
import { InlineNotice, LoadingState, EmptyState } from "../ui/Feedback";
import { AdminField, AdminPageHead, AdminSection } from "./AdminUI";
import {
  AccessIdentity,
  AccessPairPopover,
  accessTopics,
  findAccessCell,
  heldNoReadGrant,
  pairKey,
  type AccessEditorTarget,
  type AccessParticipant,
} from "./AdminAccessEditor";

const AUTO_SAVE_MS = 400;

const splitList = (value: string): string[] =>
  value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

const listText = (value: unknown): string =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : "";

const sameList = (left: string[], right: string[]) =>
  left.length === right.length && left.every((item, index) => item === right[index]);

interface HoverSummary {
  key: string;
  title: string;
  lines: string[];
  x: number;
  y: number;
}

export function AdminMatrix() {
  const [data, setData] = useState<A2AConsole>();
  const [editor, setEditor] = useState<AccessEditorTarget>();
  const [neverShare, setNeverShare] = useState("");
  const [hover, setHover] = useState<HoverSummary>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const policyRef = useRef<A2APolicy | undefined>(undefined);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);
  const neverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingNeverRef = useRef<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const next = await getA2AConsole();
      policyRef.current = next.policy;
      setData(next);
      setError(undefined);
      setNeverShare(listText(next.policy.sharingMatrix.never_share));
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () => () => {
      if (neverTimerRef.current !== undefined) clearTimeout(neverTimerRef.current);
    },
    [],
  );

  /** One edit in, the stored document out. Edits are serialized, so two quick ones never interleave. */
  const sendPatch = (patch: A2APolicyPatch, done: string) => {
    setNotice(undefined);
    const seq = ++saveSeqRef.current;
    saveChainRef.current = saveChainRef.current.then(async () => {
      try {
        const saved = await patchA2APolicy(patch);
        if (saved?.policy) {
          policyRef.current = saved.policy;
          setData((current) => (current ? { ...current, policy: saved.policy } : current));
        }
        if (seq === saveSeqRef.current) {
          setError(undefined);
          setNotice(done);
        }
      } catch (cause) {
        if (seq === saveSeqRef.current) {
          setNotice(undefined);
          setError(String((cause as Error)?.message ?? cause));
          try {
            const next = await getA2AConsole();
            policyRef.current = next.policy;
            setData(next);
            setNeverShare(listText(next.policy.sharingMatrix.never_share));
          } catch {
            /* the write error is already shown */
          }
        }
      }
    });
  };

  const adoptPolicy = useCallback((saved: A2APolicy) => {
    policyRef.current = saved;
    setData((current) => (current ? { ...current, policy: saved } : current));
  }, []);

  const updateNeverShare = (text: string) => {
    const base = policyRef.current;
    if (!base) return;
    const next = splitList(text);
    if (sameList(next, base.sharingMatrix.never_share)) return;
    sendPatch({ neverShare: next }, "never-share saved");
  };

  const flushNeverShare = () => {
    if (neverTimerRef.current !== undefined) {
      clearTimeout(neverTimerRef.current);
      neverTimerRef.current = undefined;
    }
    const pending = pendingNeverRef.current;
    pendingNeverRef.current = undefined;
    if (pending !== undefined) updateNeverShare(pending);
  };

  const scheduleNeverShare = (text: string) => {
    pendingNeverRef.current = text;
    if (neverTimerRef.current !== undefined) clearTimeout(neverTimerRef.current);
    neverTimerRef.current = setTimeout(() => {
      neverTimerRef.current = undefined;
      flushNeverShare();
    }, AUTO_SAVE_MS);
  };

  const toggleChannel = (enabled: boolean) => {
    if (!policyRef.current || policyRef.current.enabled === enabled) return;
    sendPatch({ enabled }, enabled ? "channel enabled" : "channel disabled");
  };

  const agents = data?.agents ?? [];
  const humans = data?.humans ?? [];
  const participants: AccessParticipant[] = [
    ...agents.map((agent) => ({
      kind: "agent" as const,
      id: agent.id,
      name: agent.name,
      ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
      ...(agent.avatar ? { avatar: agent.avatar } : {}),
    })),
    ...humans.map((human) => ({
      kind: "human" as const,
      id: human.id,
      name: human.name ?? human.id,
      ...(human.avatar ? { avatar: human.avatar } : {}),
    })),
  ];

  const placeTooltip = (target: HTMLElement, key: string, title: string, lines: string[]) => {
    const rect = target.getBoundingClientRect();
    const width = typeof window !== "undefined" ? window.innerWidth : 1200;
    const x = Math.min(Math.max(rect.left + rect.width / 2, 190), Math.max(190, width - 190));
    setHover({ key, title, lines, x, y: rect.bottom + 8 });
  };

  const openEditor = (from: AccessParticipant, to: AccessParticipant, event: MouseEvent<HTMLButtonElement>) => {
    setEditor({
      pair: { from, to },
      anchor: event.currentTarget.getBoundingClientRect(),
    });
    setHover(undefined);
  };

  return (
    <div className="admin-page" data-testid="a2a-console">
      <AdminPageHead
        title="access & interests"
        subtitle="Who may message whom, and which topics each side expects from the other."
      />
      {error && <InlineNotice tone="danger">{error}</InlineNotice>}
      {notice && <InlineNotice tone="info">{notice}</InlineNotice>}

      {!data ? (
        <LoadingState>reading the roster and policy…</LoadingState>
      ) : participants.length === 0 ? (
        <EmptyState title="no agents or users are configured on this deployment yet." />
      ) : (
        <div className="a2a-matrix-page" data-testid="admin-section-access">
          <div className="a2a-matrix-intro">
            <p className="settings-hint">
              Rows are the sender, columns are the peer. <strong>Access</strong> is a yes/no edge
              (turning it on is the approval); <strong>interests</strong> are the topics the row expects
              from the column for proactive sharing. Hover a cell for its summary; click it to edit.
            </p>
            <Switch
              className="a2a-channel-toggle"
              checked={data.policy.enabled}
              onChange={toggleChannel}
              testId="a2a-channel-enabled"
            >
              channel enabled
            </Switch>
          </div>
          <div className="a2a-legend" aria-hidden="true">
            <span className="a2a-legend-item is-yes">access yes</span>
            <span className="a2a-legend-item is-no">access no</span>
          </div>
          <div className="a2a-access-grid">
            <section className="a2a-matrix-pane" aria-label="participant access and interests matrix">
              <div className="a2a-matrix-wrap">
                <table className="a2a-matrix" data-testid="a2a-matrix">
                  <thead>
                    <tr>
                      <th scope="col">from \ to</th>
                      {participants.map((peer) => (
                        <th
                          scope="col"
                          key={`${peer.kind}:${peer.id}`}
                          title={`${peer.kind}: ${peer.name}`}
                          className={peer.kind === "human" ? "a2a-participant-human" : undefined}
                        >
                          <AccessIdentity participant={peer} compact />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {participants.map((from) => (
                      <tr key={`${from.kind}:${from.id}`}>
                        <th
                          scope="row"
                          title={`${from.kind}: ${from.name}`}
                          className={from.kind === "human" ? "a2a-participant-human" : undefined}
                        >
                          <AccessIdentity participant={from} compact />
                        </th>
                        {participants.map((to) => {
                          const same = from.kind === to.kind && from.id === to.id;
                          const cellKey = `${from.kind}:${from.id}-${to.kind}:${to.id}`;
                          if (same) return <td key={cellKey} className="a2a-matrix-self">—</td>;
                          const outbound = findAccessCell(data.policy, from, to);
                          const wanted = accessTopics(data.policy, from.id, to.id);
                          const hasAccess = Boolean(outbound);
                          const canMessage = data.policy.enabled && hasAccess;
                          const state = canMessage ? "yes" : "no";
                          const accessLabel = state;
                          const on = Boolean(editor && pairKey(editor.pair) === pairKey({ from, to }));
                          const key = `${from.id}-${to.id}`;
                          const held = heldNoReadGrant(data.matrix, from, to);
                          const accessLine = canMessage
                            ? held
                              ? `access: yes — ${to.id} cannot read ${from.id} yet (grant it under Users)`
                              : "access: yes"
                            : hasAccess
                              ? `access: no (${data.policy.enabled ? "blocked" : "a2a_disabled"})`
                              : "access: no (no access grant)";
                          const lines = [
                            accessLine,
                            wanted.length
                              ? `interests: ${wanted.join(", ")} — ${from.id} expects from ${to.id}`
                              : "interests: none",
                          ];
                          const aria = `${from.id} to ${to.id}: access ${accessLabel}; interests ${wanted.length ? wanted.join(", ") : "none"}`;
                          return (
                            <td key={cellKey}>
                              <button
                                type="button"
                                className={`a2a-matrix-cell a2a-pair-cell is-${state}${on ? " is-on" : ""}`}
                                onClick={(event) => openEditor(from, to, event)}
                                onMouseEnter={(event) => placeTooltip(event.currentTarget, key, `${from.id} → ${to.id}`, lines)}
                                onMouseLeave={() => setHover(undefined)}
                                onFocus={(event) => placeTooltip(event.currentTarget, key, `${from.id} → ${to.id}`, lines)}
                                onBlur={() => setHover(undefined)}
                                aria-label={aria}
                                aria-haspopup="dialog"
                                aria-expanded={on}
                                data-testid={`matrix-${from.id}-${to.id}`}
                              >
                                <span className={`a2a-cell-cat is-access${canMessage ? "" : " is-blocked"}`}>
                                  access {accessLabel}
                                </span>
                                {wanted.length > 0 && (
                                  <span className="a2a-cell-cat is-interest">interests {wanted.length}</span>
                                )}
                              </button>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {editor && (
            <AccessPairPopover
              key={pairKey(editor.pair)}
              target={editor}
              policy={data.policy}
              matrix={data.matrix}
              onPolicy={adoptPolicy}
              onClose={() => setEditor(undefined)}
            />
          )}

          <AdminSection
            title="never share"
            icon="lock"
            className="a2a-never-share"
            description="topics that never leave an owner's agents, regardless of any access cell; changes apply automatically."
          >
            <AdminField label="never share topics" htmlFor="a2a-never-share" hint="comma separated">
              <input
                id="a2a-never-share"
                value={neverShare}
                onChange={(event) => {
                  const value = event.target.value;
                  setNeverShare(value);
                  scheduleNeverShare(value);
                }}
                onBlur={flushNeverShare}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    flushNeverShare();
                  }
                }}
                placeholder="health, finances"
                data-testid="never-share"
              />
            </AdminField>
          </AdminSection>
        </div>
      )}

      {hover && (
        <div
          className="a2a-cell-tooltip"
          role="tooltip"
          style={{ left: hover.x, top: hover.y }}
          data-testid="cell-summary"
          data-cell={hover.key}
        >
          <strong>{hover.title}</strong>
          {hover.lines.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </div>
      )}
    </div>
  );
}
