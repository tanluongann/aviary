// The communication matrix (agents and humans): one cell per ordered pair (row → column). Access is
// a yes/no edge — switching it on is the admin's approval — and interests are the topics the row expects
// from the column for proactive sharing. Edits apply automatically (the toggle immediately, text
// fields after a short pause or on blur). Each one is a targeted PATCH the server applies to the
// stored policy, so the window holds no cell logic of its own — a service account edits the same
// edge through the same code. Hovering a cell shows its full summary.
import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import type { A2AConsole, A2APolicy, A2APolicyPatch, A2ASharingCell } from "../types";
import { getA2AConsole, patchA2APolicy } from "../lib/admin";
import { Avatar } from "../ui/Avatar";
import { Switch } from "../ui/Switch";
import { IconButton } from "../ui/primitives";
import { InlineNotice, LoadingState, EmptyState } from "../ui/Feedback";
import { AdminField, AdminPageHead, AdminSection } from "./AdminUI";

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

type ParticipantKind = "agent" | "human";

interface Participant {
  kind: ParticipantKind;
  id: string;
}

function findCell(policy: A2APolicy, from: Participant, to: Participant): A2ASharingCell | undefined {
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
  for (const [agentId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(value)) {
      out[agentId] = value.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
    }
  }
  return out;
}

function interestTopics(policy: A2APolicy, from: string, to: string): string[] {
  const entry = policy.interests?.[from];
  return wantsFromOf(entry)[to] ?? [];
}

interface Pair {
  from: string;
  fromKind: ParticipantKind;
  to: string;
  toKind: ParticipantKind;
}

const pairKey = (pair: Pair): string => `${pair.fromKind}:${pair.from}>${pair.toKind}:${pair.to}`;

const participant = (pair: Pair, side: "from" | "to"): Participant => ({
  kind: side === "from" ? pair.fromKind : pair.toKind,
  id: side === "from" ? pair.from : pair.to,
});

const accessOf = (policy: A2APolicy, pair: Pair): boolean =>
  Boolean(findCell(policy, participant(pair, "from"), participant(pair, "to")));

/**
 * Why a line from an agent to a person would still be refused with the access edge in place. The
 * server knows; the window only shows it.
 */
function heldReason(data: A2AConsole, from: Participant, to: Participant): string | undefined {
  const cell = data.matrix?.rows
    .find((row) => row.from === from.id && (row.fromKind ?? "agent") === from.kind)
    ?.cells.find((entry) => entry.to === to.id && (entry.toKind ?? "agent") === to.kind);
  return cell?.outbound && cell.reason === "no_read_grant" ? cell.reason : undefined;
}

interface HoverSummary {
  key: string;
  title: string;
  lines: string[];
  x: number;
  y: number;
}

export function AdminMatrix() {
  const [data, setData] = useState<A2AConsole>();
  const [pair, setPair] = useState<Pair>();
  const [interestTopicsDraft, setInterestTopicsDraft] = useState("");
  const [neverShare, setNeverShare] = useState("");
  const [hover, setHover] = useState<HoverSummary>();
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const policyRef = useRef<A2APolicy | undefined>(undefined);
  const pairRef = useRef<Pair | undefined>(undefined);
  // A pending access edit must show at once, before the server answers: the ref is the value, the
  // counter is what makes the checkbox repaint.
  const [, repaint] = useReducer((tick: number) => tick + 1, 0);
  const saveChainRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);
  // What this window has asked for but the server has not confirmed yet. A second edit is compared
  // against it, not against the last answer, so two quick toggles both reach the server.
  const accessIntentRef = useRef(new Map<string, boolean>());
  const interestsIntentRef = useRef(new Map<string, string[]>());
  const interestTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingInterestRef = useRef<{ pair: Pair; text: string } | undefined>(undefined);
  const neverTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const pendingNeverRef = useRef<string | undefined>(undefined);

  const load = useCallback(async () => {
    try {
      const next = await getA2AConsole();
      policyRef.current = next.policy;
      setData(next);
      setError(undefined);
      setNeverShare(listText(next.policy.sharingMatrix.never_share));
      const ids = new Set([
        ...next.agents.map((agent) => `agent:${agent.id}`),
        ...next.humans.map((human) => `human:${human.id}`),
      ]);
      setPair((current) =>
        current && ids.has(`${current.fromKind}:${current.from}`) && ids.has(`${current.toKind}:${current.to}`)
          ? current
          : undefined,
      );
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(
    () => () => {
      if (interestTimerRef.current !== undefined) clearTimeout(interestTimerRef.current);
      if (neverTimerRef.current !== undefined) clearTimeout(neverTimerRef.current);
    },
    [],
  );

  /** After a refused write the window goes back to what the server actually holds. */
  const forgetIntents = () => {
    accessIntentRef.current.clear();
    interestsIntentRef.current.clear();
    repaint();
  };

  /** One edit in, the stored document out. Edits are serialized, so two quick ones never interleave. */
  const sendPatch = (patch: A2APolicyPatch, done: string) => {
    setNotice(undefined);
    const seq = ++saveSeqRef.current;
    saveChainRef.current = saveChainRef.current.then(async () => {
      // The cell the editor has open when the answer lands; nothing else re-syncs its drafts.
      const open = pairRef.current;
      const unsent = () => pendingInterestRef.current !== undefined || interestTimerRef.current !== undefined;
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
        // nothing is being typed for the open cell: show the server's topics in their stored form
        if (open && saved?.policy && !unsent()) {
          setInterestTopicsDraft(listText(interestTopics(saved.policy, open.from, open.to)));
        }
      } catch (cause) {
        if (seq === saveSeqRef.current) {
          forgetIntents();
          setNotice(undefined);
          setError(String((cause as Error)?.message ?? cause));
          try {
            const next = await getA2AConsole();
            policyRef.current = next.policy;
            setData(next);
            setNeverShare(listText(next.policy.sharingMatrix.never_share));
            if (open && !unsent()) {
              setInterestTopicsDraft(listText(interestTopics(next.policy, open.from, open.to)));
            }
          } catch {
            /* the write error is already shown */
          }
        }
      }
    });
  };

  const updateCellAccess = (targetPair: Pair, enabled: boolean) => {
    const base = policyRef.current;
    if (!base) return;
    const key = pairKey(targetPair);
    const current = accessIntentRef.current.get(key) ?? accessOf(base, targetPair);
    if (enabled === current) return;
    accessIntentRef.current.set(key, enabled);
    repaint();
    // Access is a yes/no edge; the admin ticking this box is the approval.
    sendPatch(
      { cells: [{ from: participant(targetPair, "from"), to: participant(targetPair, "to"), access: enabled }] },
      enabled ? "access saved" : "access removed",
    );
  };

  const updateInterests = (targetPair: Pair, text: string) => {
    const base = policyRef.current;
    if (!base) return;
    const list = splitList(text);
    const key = pairKey(targetPair);
    const current = interestsIntentRef.current.get(key) ?? interestTopics(base, targetPair.from, targetPair.to);
    if (sameList(list, current)) return;
    interestsIntentRef.current.set(key, list);
    sendPatch(
      { cells: [{ from: participant(targetPair, "from"), to: participant(targetPair, "to"), interests: list }] },
      "interests saved",
    );
  };

  const updateNeverShare = (text: string) => {
    const base = policyRef.current;
    if (!base) return;
    const next = splitList(text);
    if (sameList(next, base.sharingMatrix.never_share)) return;
    sendPatch({ neverShare: next }, "never-share saved");
  };

  const flushInterest = () => {
    if (interestTimerRef.current !== undefined) {
      clearTimeout(interestTimerRef.current);
      interestTimerRef.current = undefined;
    }
    const pending = pendingInterestRef.current;
    pendingInterestRef.current = undefined;
    if (pending) updateInterests(pending.pair, pending.text);
  };

  const scheduleInterest = (targetPair: Pair, text: string) => {
    pendingInterestRef.current = { pair: targetPair, text };
    if (interestTimerRef.current !== undefined) clearTimeout(interestTimerRef.current);
    interestTimerRef.current = setTimeout(() => {
      interestTimerRef.current = undefined;
      flushInterest();
    }, AUTO_SAVE_MS);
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

  const pickPair = (next: Pair) => {
    if (!data) return;
    flushInterest();
    flushNeverShare();
    const base = policyRef.current ?? data.policy;
    pairRef.current = next;
    setPair(next);
    setInterestTopicsDraft(
      listText(interestsIntentRef.current.get(pairKey(next)) ?? interestTopics(base, next.from, next.to)),
    );
    setHover(undefined);
  };

  const closeEditor = () => {
    flushInterest();
    flushNeverShare();
    pairRef.current = undefined;
    setPair(undefined);
  };

  const toggleChannel = (enabled: boolean) => {
    if (!policyRef.current || policyRef.current.enabled === enabled) return;
    sendPatch({ enabled }, enabled ? "channel enabled" : "channel disabled");
  };

  const agents = data?.agents ?? [];
  const humans = data?.humans ?? [];
  const participants = [
    ...agents.map((agent) => ({ kind: "agent" as const, id: agent.id, name: agent.name, hue: agent.hue, avatar: agent.avatar })),
    ...humans.map((human) => ({ kind: "human" as const, id: human.id, name: human.name ?? human.id, hue: undefined, avatar: human.avatar })),
  ];

  const placeTooltip = (target: HTMLElement, key: string, title: string, lines: string[]) => {
    const rect = target.getBoundingClientRect();
    const width = typeof window !== "undefined" ? window.innerWidth : 1200;
    const x = Math.min(Math.max(rect.left + rect.width / 2, 190), Math.max(190, width - 190));
    setHover({ key, title, lines, x, y: rect.bottom + 8 });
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
              from the column for proactive sharing. Hover a cell for its summary.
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
                          <span className="a2a-participant-head">
                            <Avatar name={peer.name} seed={`${peer.kind}-${peer.id}`} hue={peer.hue} image={peer.avatar} />
                            <span>{peer.id}</span>
                          </span>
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
                          <span className="a2a-participant-head">
                            <Avatar name={from.name} seed={`${from.kind}-${from.id}`} hue={from.hue} image={from.avatar} />
                            <span>{from.id}</span>
                          </span>
                        </th>
                        {participants.map((to) => {
                          const same = from.kind === to.kind && from.id === to.id;
                          const cellKey = `${from.kind}:${from.id}-${to.kind}:${to.id}`;
                          if (same) return <td key={cellKey} className="a2a-matrix-self">—</td>;
                          const outbound = findCell(
                            data.policy,
                            { kind: from.kind, id: from.id },
                            { kind: to.kind, id: to.id },
                          );
                          const wanted = interestTopics(data.policy, from.id, to.id);
                          const hasAccess = Boolean(outbound);
                          const canMessage = data.policy.enabled && hasAccess;
                          const state = canMessage ? "yes" : "no";
                          const accessLabel = state;
                          const on = Boolean(
                            pair &&
                              pair.fromKind === from.kind &&
                              pair.from === from.id &&
                              pair.toKind === to.kind &&
                              pair.to === to.id,
                          );
                          const key = `${from.id}-${to.id}`;
                          // The line is said in a chat the person has to be able to open; the edge alone
                          // does not carry it until they can.
                          const held = heldReason(data, from, to) === "no_read_grant";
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
                                onClick={() =>
                                  pickPair({
                                    from: from.id,
                                    fromKind: from.kind,
                                    to: to.id,
                                    toKind: to.kind,
                                  })
                                }
                                onMouseEnter={(event) => placeTooltip(event.currentTarget, key, `${from.id} → ${to.id}`, lines)}
                                onMouseLeave={() => setHover(undefined)}
                                onFocus={(event) => placeTooltip(event.currentTarget, key, `${from.id} → ${to.id}`, lines)}
                                onBlur={() => setHover(undefined)}
                                aria-label={aria}
                                aria-pressed={on}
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
            <aside className="a2a-editor-pane" aria-label="cell editor">
              {pair ? (
                <div className="a2a-cell-editor" data-testid="cell-editor">
                  <header className="a2a-editor-head">
                    <div className="a2a-editor-title">
                      <span className="a2a-editor-people" aria-hidden="true">
                        {[participants.find((entry) => entry.id === pair.from && entry.kind === pair.fromKind), participants.find((entry) => entry.id === pair.to && entry.kind === pair.toKind)]
                          .filter(Boolean)
                          .map((entry, index) => (
                            <span className="a2a-editor-person" key={`${entry!.kind}:${entry!.id}`}>
                              {index === 1 && <span>→</span>}
                              <Avatar name={entry!.name} seed={`${entry!.kind}-${entry!.id}`} hue={entry!.hue} image={entry!.avatar} />
                            </span>
                          ))}
                      </span>
                      <h2>
                        {pair.from} → {pair.to}
                      </h2>
                    </div>
                    <IconButton
                      icon="close"
                      label="close cell editor"
                      size={28}
                      iconSize={14}
                      onClick={closeEditor}
                      className="a2a-editor-close"
                    />
                  </header>
                  <div className="a2a-editor-panel">
                    <div className="a2a-editor-access">
                      <Switch
                        className="people-check"
                        checked={accessIntentRef.current.get(pairKey(pair)) ?? accessOf(data.policy, pair)}
                        onChange={(next) => updateCellAccess(pair, next)}
                        testId="cell-enabled"
                      >
                        access — allow {pair.from} to message {pair.to}
                      </Switch>
                      <p className="settings-hint">
                        switching this on is the admin&apos;s approval; changes apply immediately and direct
                        messages, tasks and files are not content-filtered.
                      </p>
                      {heldReason(data, participant(pair, "from"), participant(pair, "to")) === "no_read_grant" && (
                        <p className="settings-hint" data-testid="cell-held">
                          {pair.to} cannot read {pair.from} yet, so the agent&apos;s messages cannot reach them:
                          grant access to the agent under Users.
                        </p>
                      )}
                    </div>
                    <AdminField
                      label={`expected topics from ${pair.to}`}
                      htmlFor="a2a-interest-topics"
                      hint="comma separated"
                    >
                      <input
                        id="a2a-interest-topics"
                        value={interestTopicsDraft}
                        onChange={(event) => {
                          const value = event.target.value;
                          setInterestTopicsDraft(value);
                          scheduleInterest(pair, value);
                        }}
                        onBlur={flushInterest}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            flushInterest();
                          }
                        }}
                        placeholder="design, avatars"
                        data-testid="interest-topics"
                      />
                    </AdminField>
                    <p className="settings-hint">
                      interests: what {pair.from} expects from {pair.to} for proactive/nightly sharing.
                      changes apply automatically; leaving this empty clears it. interests grant nothing and
                      the access edge is the gate.
                    </p>
                  </div>
                </div>
              ) : (
                <div className="a2a-empty-pane">
                  <p className="settings-hint">
                    select a row → column cell to toggle access and edit the topics the row expects from
                    the column.
                  </p>
                </div>
              )}
            </aside>
          </div>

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
