// The access & interests matrix, sliced to one participant. The agent and user details panels share
// this view: `from <id>` is who they may message and the topics they expect from each peer; `to <id>`
// is who may message them and what each peer expects from them. Clicking any row opens the same pair
// popover editor the full matrix uses; the matrix link is still one action away.

import { useEffect, useMemo, useState, type MouseEvent } from "react";
import type { A2AConsole, A2APolicy } from "../types";
import { Button } from "../ui/primitives";
import { InlineNotice } from "../ui/Feedback";
import {
  AccessIdentity,
  AccessPairPopover,
  accessTopics,
  findAccessCell,
  heldNoReadGrant,
  type AccessEditorTarget,
  type AccessParticipant,
} from "./AdminAccessEditor";
import { AdminSection } from "./AdminUI";

export interface AccessSliceActor {
  kind: "agent" | "human";
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
  status?: "active" | "disabled";
}

interface SliceParticipant extends AccessParticipant {}

interface AccessSliceEntry {
  peer: SliceParticipant;
  access: boolean;
  canMessage: boolean;
  reason?: string;
  topics: string[];
}

function AccessGroup({
  direction,
  actor,
  entries,
  testIdPrefix,
  editingKey,
  onEdit,
}: {
  direction: "from" | "to";
  actor: AccessSliceActor;
  entries: AccessSliceEntry[];
  testIdPrefix: string;
  editingKey?: string;
  onEdit: (peer: SliceParticipant, event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const title = direction === "from" ? `from ${actor.id}` : `to ${actor.id}`;
  const hint =
    direction === "from"
      ? `who ${actor.id} may message and what ${actor.kind === "human" ? "they expect" : "it expects"} from each peer`
      : `who may message ${actor.id} and what each peer expects from ${actor.kind === "human" ? "them" : "it"}`;
  return (
    <div
      className="agent-access-group"
      data-testid={`${testIdPrefix}-access-${direction}-${actor.id}`}
    >
      <div className="agent-access-group-head">
        <h3 className="agent-access-title">{title}</h3>
        <p className="settings-hint">{hint}</p>
      </div>
      {entries.length === 0 ? (
        <p className="settings-hint">No other agents or people are configured yet.</p>
      ) : (
        <ul className="agent-access-rows">
          {entries.map((entry) => {
            const rowKey = `${direction}:${entry.peer.kind}:${entry.peer.id}`;
            return (
              <li key={`${entry.peer.kind}:${entry.peer.id}`}>
                <button
                  type="button"
                  className={`agent-access-row${editingKey === rowKey ? " is-on" : ""}`}
                  onClick={(event) => onEdit(entry.peer, event)}
                  aria-haspopup="dialog"
                  aria-expanded={editingKey === rowKey}
                  aria-label={`${direction === "from" ? `${actor.id} to ${entry.peer.id}` : `${entry.peer.id} to ${actor.id}`}: access ${entry.access ? "yes" : "no"}; interests ${entry.topics.length ? entry.topics.join(", ") : "none"}`}
                  data-testid={`${testIdPrefix}-access-${direction}-${actor.id}-${entry.peer.id}`}
                >
                  <AccessIdentity participant={entry.peer}>
                    <span className="agent-access-facts">
                      <span className={`agent-access-access${entry.access ? " is-yes" : ""}`}>
                        access {entry.access ? "yes" : "no"}
                      </span>
                      {entry.topics.length > 0 ? (
                        <span className="agent-access-interests">interests: {entry.topics.join(", ")}</span>
                      ) : (
                        <span className="agent-access-interests is-empty">interests: none</span>
                      )}
                      {entry.access && !entry.canMessage && (
                        <span className="agent-access-note">
                          {entry.reason === "a2a_disabled"
                            ? "channel off"
                            : entry.reason === "no_read_grant"
                              ? "cannot open a chat yet — grant read under Users"
                              : "blocked"}
                        </span>
                      )}
                    </span>
                  </AccessIdentity>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function AdminAccessSlices({
  data,
  actor,
  onOpenMatrix,
}: {
  data?: A2AConsole;
  actor: AccessSliceActor;
  onOpenMatrix?: () => void;
}) {
  const kindLabel = actor.kind === "human" ? "user" : "agent";
  const testIdPrefix = actor.kind === "human" ? "user" : "agent";
  const [localPolicy, setLocalPolicy] = useState<A2APolicy>();
  const [editor, setEditor] = useState<{ rowKey: string; target: AccessEditorTarget }>();

  useEffect(() => {
    setLocalPolicy(undefined);
  }, [data?.policy]);

  useEffect(() => {
    setEditor(undefined);
  }, [actor.kind, actor.id]);

  const policy = localPolicy ?? data?.policy;
  const actorParticipant = useMemo<AccessParticipant>(
    () => ({
      kind: actor.kind,
      id: actor.id,
      name: actor.name,
      ...(actor.hue !== undefined ? { hue: actor.hue } : {}),
      ...(actor.avatar ? { avatar: actor.avatar } : {}),
    }),
    [actor.kind, actor.id, actor.name, actor.hue, actor.avatar],
  );

  const slices = useMemo(() => {
    if (
      !data ||
      !policy ||
      !Array.isArray(data.agents) ||
      !Array.isArray(data.humans) ||
      !data.matrix ||
      !Array.isArray(data.matrix.rows)
    ) {
      return undefined;
    }
    const participants: SliceParticipant[] = [
      ...data.agents.map((agent) => ({
        kind: "agent" as const,
        id: agent.id,
        name: agent.name,
        ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
        ...(agent.avatar ? { avatar: agent.avatar } : {}),
      })),
      ...data.humans.map((human) => ({
        kind: "human" as const,
        id: human.id,
        name: human.name ?? human.id,
        ...(human.avatar ? { avatar: human.avatar } : {}),
      })),
    ];
    const inMatrix = participants.some((entry) => entry.kind === actor.kind && entry.id === actor.id);
    const peers = participants.filter((entry) => !(entry.kind === actor.kind && entry.id === actor.id));
    const pairState = (from: SliceParticipant, to: SliceParticipant) => {
      const hasCell = Boolean(findAccessCell(policy, from, to));
      let reason: string | undefined;
      if (!policy.enabled) reason = "a2a_disabled";
      else if (!hasCell) reason = "no_matrix_cell";
      else if (heldNoReadGrant(data.matrix, from, to)) reason = "no_read_grant";
      return {
        access: hasCell,
        canMessage: !reason,
        ...(reason ? { reason } : {}),
        topics: accessTopics(policy, from.id, to.id),
      };
    };
    return {
      inMatrix,
      channelEnabled: policy.enabled,
      outbound: peers.map((peer) => ({ peer, ...pairState(actorParticipant, peer) })),
      inbound: peers.map((peer) => ({ peer, ...pairState(peer, actorParticipant) })),
    };
  }, [actor.kind, actor.id, actorParticipant, data, policy]);

  const openEditor = (direction: "from" | "to", peer: SliceParticipant, event: MouseEvent<HTMLButtonElement>) => {
    const rowKey = `${direction}:${peer.kind}:${peer.id}`;
    setEditor({
      rowKey,
      target: {
        pair:
          direction === "from"
            ? { from: actorParticipant, to: peer }
            : { from: peer, to: actorParticipant },
        anchor: event.currentTarget.getBoundingClientRect(),
      },
    });
  };

  return (
    <AdminSection
      title="access & interests"
      icon="key"
      description={`From and to this ${kindLabel} in the access & interests matrix — who may message whom and which topics each expects.`}
      actions={
        onOpenMatrix ? (
          <Button onClick={onOpenMatrix} testId={`open-access-${actor.id}`}>
            open matrix
          </Button>
        ) : undefined
      }
    >
      {!slices || !policy ? (
        <p className="settings-hint" data-testid={`${testIdPrefix}-access-empty`}>
          Access &amp; interests are unavailable right now.
        </p>
      ) : slices.inMatrix ? (
        <>
          {!slices.channelEnabled && (
            <InlineNotice tone="warn">
              The communication channel is off; access cells are stored, but messages are blocked.
            </InlineNotice>
          )}
          <div className="agent-access-groups">
            <AccessGroup
              direction="from"
              actor={actor}
              entries={slices.outbound}
              testIdPrefix={testIdPrefix}
              editingKey={editor?.rowKey}
              onEdit={(peer, event) => openEditor("from", peer, event)}
            />
            <AccessGroup
              direction="to"
              actor={actor}
              entries={slices.inbound}
              testIdPrefix={testIdPrefix}
              editingKey={editor?.rowKey}
              onEdit={(peer, event) => openEditor("to", peer, event)}
            />
          </div>
          {editor && (
            <AccessPairPopover
              key={editor.rowKey}
              target={editor.target}
              policy={policy}
              matrix={data?.matrix}
              onPolicy={(saved) => setLocalPolicy(saved)}
              onClose={() => setEditor(undefined)}
            />
          )}
        </>
      ) : (
        <p className="settings-hint" data-testid={`${testIdPrefix}-access-empty`}>
          {actor.status === "disabled"
            ? actor.kind === "human"
              ? "This user is disabled and not in the access matrix. Re-enable them to manage their access and interests."
              : "This agent is disabled and not in the access matrix. Re-enable it to manage its access and interests."
            : actor.kind === "human"
              ? "This user is not in the access matrix yet."
              : "This agent is not in the access matrix yet."}
        </p>
      )}
    </AdminSection>
  );
}
