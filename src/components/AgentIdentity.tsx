// Who the conversation belongs to — avatar with presence, agent name, harness · instance. One
// definition, used by the reading pane's header (laptop) and by the phone's back bar, so the two
// cannot drift from each other or from the tree rows they mirror.

import type { Agent, Runtime } from "../types";
import { Avatar } from "../ui/Avatar";

/**
 * `harness · instance`, plus the one word of debt when the harness is not answering its own contract.
 * One definition for the tree row, the tree's runtime row and the chat header, so the three cannot
 * disagree about how a runtime is being read.
 */
export function RuntimeMeta({ runtime, withHost = false }: { runtime: Runtime; withHost?: boolean }) {
  const source = runtime.readVia;
  return (
    <span className="rt-kind">
      {withHost ? runtime.kind : `${runtime.kind} · ${runtime.instance}`}
      {source && (
        <span className="rt-source" data-testid="runtime-source">{` · via ${source}`}</span>
      )}
    </span>
  );
}

export function AgentIdentity({
  agent,
  runtime,
  avatarHue,
  avatarInitials,
  avatarImage,
  avatarAura = false,
}: {
  agent: Agent;
  runtime?: Runtime;
  avatarHue?: number;
  avatarInitials?: string;
  /** the agent's own portrait, when its appearance file declares one */
  avatarImage?: string;
  /** private mode and this agent has sensitive sessions */
  avatarAura?: boolean;
}) {
  return (
    <>
      <span className="avatar-wrap">
        <Avatar name={agent.name} seed={agent.id} hue={avatarHue} initials={avatarInitials} image={avatarImage} aura={avatarAura} />
        {runtime && <span className={`presence ${runtime.reachable ? "dot-on" : "dot-off"}`} aria-hidden="true" />}
      </span>
      <span className="identity-lines">
        <span className="row-title">{agent.name}</span>
        {runtime && <RuntimeMeta runtime={runtime} />}
      </span>
    </>
  );
}
