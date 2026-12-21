// The access & interests matrix, sliced to one participant. The agent and user details panels share
// this read-only view: `from <id>` is who they may message and the topics they expect from each peer;
// `to <id>` is who may message them and what each peer expects from them. Editing stays in the full
// matrix, one action away.
import { useMemo } from "react";
import type { A2AConsole, A2APolicy, A2ASharingCell } from "../types";
import { Avatar } from "../ui/Avatar";
import { InlineNotice } from "../ui/Feedback";
import { Button } from "../ui/primitives";
import { AdminSection } from "./AdminUI";

export interface AccessSliceActor {
  kind: "agent" | "human";
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
  status?: "active" | "disabled";
}

interface SliceParticipant {
  kind: "agent" | "human";
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
}

interface AccessSliceEntry {
  peer: SliceParticipant;
  access: boolean;
  canMessage: boolean;
  reason?: string;
  topics: string[];
}

function policyCell(
  policy: A2APolicy,
  from: SliceParticipant,
  to: SliceParticipant,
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

const sliceTopics = (policy: A2APolicy, fromId: string, toId: string): string[] =>
  wantsFromOf(policy.interests?.[fromId])[toId] ?? [];

function AccessGroup({
  direction,
  actor,
  entries,
  testIdPrefix,
}: {
  direction: "from" | "to";
  actor: AccessSliceActor;
  entries: AccessSliceEntry[];
  testIdPrefix: string;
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
          {entries.map((entry) => (
            <li
              className="agent-access-row"
              key={`${entry.peer.kind}:${entry.peer.id}`}
              data-testid={`${testIdPrefix}-access-${direction}-${actor.id}-${entry.peer.id}`}
            >
              <Avatar
                name={entry.peer.name}
                seed={`${entry.peer.kind}-${entry.peer.id}`}
                hue={entry.peer.hue}
                image={entry.peer.avatar}
              />
              <div className="agent-access-body">
                <div className="agent-access-main">
                  <span className="agent-access-name">{entry.peer.name}</span>
                  <span className="agent-access-kind">
                    {entry.peer.kind}
                    {entry.peer.id !== entry.peer.name ? ` · ${entry.peer.id}` : ""}
                  </span>
                </div>
                <div className="agent-access-facts">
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
                </div>
              </div>
            </li>
          ))}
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
  const slices = useMemo(() => {
    if (
      !data ||
      !Array.isArray(data.agents) ||
      !Array.isArray(data.humans) ||
      !data.policy ||
      !data.matrix ||
      !Array.isArray(data.matrix.rows)
    ) {
      return undefined;
    }
    const self: SliceParticipant = {
      kind: actor.kind,
      id: actor.id,
      name: actor.name,
      ...(actor.hue !== undefined ? { hue: actor.hue } : {}),
      ...(actor.avatar ? { avatar: actor.avatar } : {}),
    };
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
      const row = data.matrix.rows.find(
        (entry) => entry.from === from.id && (entry.fromKind ?? "agent") === from.kind,
      );
      const cell = row?.cells.find((entry) => entry.to === to.id && (entry.toKind ?? "agent") === to.kind);
      const hasCell = Boolean(policyCell(data.policy, from, to));
      const access = cell ? Boolean(cell.outbound) : hasCell;
      const canMessage = cell ? cell.canMessage : data.policy.enabled && hasCell;
      const reason =
        cell?.reason ?? (!data.policy.enabled ? "a2a_disabled" : !hasCell ? "no_matrix_cell" : undefined);
      return {
        access,
        canMessage,
        ...(reason ? { reason } : {}),
        topics: sliceTopics(data.policy, from.id, to.id),
      };
    };
    return {
      inMatrix,
      channelEnabled: data.policy.enabled,
      outbound: peers.map((peer) => ({ peer, ...pairState(self, peer) })),
      inbound: peers.map((peer) => ({ peer, ...pairState(peer, self) })),
    };
  }, [actor.id, actor.kind, actor.name, actor.hue, actor.avatar, data]);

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
      {!slices ? (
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
            />
            <AccessGroup direction="to" actor={actor} entries={slices.inbound} testIdPrefix={testIdPrefix} />
          </div>
        </>
      ) : (
        <p className="settings-hint" data-testid={`${testIdPrefix}-access-empty`}>
          {actor.status === "disabled"
            ? actor.kind === "human"
              ? "This user is disabled and not in the access matrix. Re-enable them to manage their access and interests."
              : "This agent is disabled and not in the access matrix. Re-enable it to manage its access and interests."
            : actor.kind === "human"
              ? "This user is not in the access matrix yet."
              : "This agent is not in the access matrix yet; it joins the matrix once its runtime connects."}
        </p>
      )}
    </AdminSection>
  );
}
