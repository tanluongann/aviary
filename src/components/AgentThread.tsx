// A hub A2A thread read through the standard conversation surface: the same header, transcript
// renderer (Items) and composer gate as a harness session. The session is the synthetic read-only
// `a2a` one built from the hub's messages, so the existing surface rules decide what is writable —
// nothing here is — and the composer explains the peer read-only reason.

import type { Agent, CurrentUser, Session } from "../types";
import { resolveAvatar } from "../lib/theme";
import { SessionDetail } from "./SessionDetail";

export function AgentThread({
  session,
  agent,
  agents,
  user,
  now,
  loading = false,
  error,
  onRetry,
  onBack,
  compact = false,
}: {
  session: Session;
  agent: Agent;
  agents: Agent[];
  user: CurrentUser;
  now: Date;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onBack: () => void;
  compact?: boolean;
}) {
  const avatar = resolveAvatar(agent);
  return (
    <SessionDetail
      session={session}
      agent={agent}
      agents={agents}
      user={user}
      avatarHue={avatar.hue}
      avatarInitials={avatar.initials}
      avatarImage={avatar.image}
      now={now}
      compact={compact}
      onBack={onBack}
      backLabel={`back to ${agent.name}`}
      onDecide={() => undefined}
      onSend={() => undefined}
      transcript={loading || error ? { loading, error, onRetry } : undefined}
      placeholder="this hub thread is read-only here"
    />
  );
}
