// The administration console's overview: the fleet, its people and the communication channel in one
// readable summary, with a way into each section. It reads the same admin APIs the sections use, so
// the counts cannot disagree with what opening a section shows.
import { useCallback, useEffect, useMemo, useState } from "react";
import type { AdminAgents as AdminAgentsResponse, AdminPeople, A2AConsole } from "../types";
import type { AdminSection } from "../lib/route";
import { getA2AConsole, listAgents, listPeople } from "../lib/admin";
import { InlineNotice, LoadingState } from "../ui/Feedback";
import { Button } from "../ui/primitives";
import { AdminPageHead, AdminSection as AdminSectionCard } from "./AdminUI";

export function AdminOverview({ onSection }: { onSection: (section: AdminSection) => void }) {
  const [consoleData, setConsoleData] = useState<A2AConsole>();
  const [adminData, setAdminData] = useState<AdminAgentsResponse>();
  const [people, setPeople] = useState<AdminPeople>();
  const [error, setError] = useState<string>();

  const load = useCallback(async () => {
    try {
      const [nextConsole, nextAgents, nextPeople] = await Promise.all([getA2AConsole(), listAgents(), listPeople()]);
      setConsoleData(nextConsole);
      setAdminData(nextAgents);
      setPeople(nextPeople);
      setError(undefined);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const summary = useMemo(() => {
    const ids = new Set<string>();
    for (const agent of adminData?.agents ?? []) ids.add(agent.id);
    for (const agent of consoleData?.agents ?? []) ids.add(agent.id);
    const runtimes = (adminData?.agents ?? []).flatMap((agent) => agent.runtimes);
    const policy = consoleData?.policy;
    const interestCells = Object.values(policy?.interests ?? {}).reduce(
      (sum, entry) => sum + Object.keys((entry as { wantsFrom?: Record<string, unknown> })?.wantsFrom ?? {}).length,
      0,
    );
    const userList = people?.people ?? [];
    return {
      agents: ids.size,
      online: (consoleData?.agents ?? []).filter((agent) => agent.online).length,
      activeRuntimes: runtimes.filter((runtime) => runtime.status === "active").length,
      pendingRuntimes: runtimes.filter((runtime) => runtime.status === "pending").length,
      users: userList.length,
      admins: userList.filter((person) => person.role === "admin").length,
      members: userList.filter((person) => person.role === "member").length,
      channelEnabled: policy?.enabled === true,
      accessCells: policy?.sharingMatrix.cells.length ?? 0,
      interestCells,
      neverShare: policy?.sharingMatrix.never_share.length ?? 0,
    };
  }, [adminData, consoleData, people]);

  return (
    <div className="admin-page" data-testid="admin-overview">
      <AdminPageHead title="overview" subtitle="The fleet, its people and the communication channel at a glance." />
      {error ? (
        <InlineNotice tone="danger">{error}</InlineNotice>
      ) : !consoleData || !adminData || !people ? (
        <LoadingState>reading the console…</LoadingState>
      ) : (
      <div className="admin-overview-grid">
        <AdminSectionCard
          title="agents"
          icon="people"
          description="the fleet roster, runtimes and onboarding state."
          actions={
            <Button onClick={() => onSection("agents")} testId="overview-open-agents">
              open agents
            </Button>
          }
        >
          <div className="admin-stat-grid">
            <div className="admin-stat"><span className="admin-stat-value">{summary.agents}</span><span className="admin-stat-label">agents</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.online}</span><span className="admin-stat-label">online</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.activeRuntimes}</span><span className="admin-stat-label">active runtimes</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.pendingRuntimes}</span><span className="admin-stat-label">pending runtimes</span></div>
          </div>
        </AdminSectionCard>

        <AdminSectionCard
          title="users"
          icon="lock"
          description="who can sign in and what each person may open."
          actions={
            <Button onClick={() => onSection("users")} testId="overview-open-users">
              open users
            </Button>
          }
        >
          <div className="admin-stat-grid">
            <div className="admin-stat"><span className="admin-stat-value">{summary.users}</span><span className="admin-stat-label">users</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.admins}</span><span className="admin-stat-label">admins</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.members}</span><span className="admin-stat-label">members</span></div>
          </div>
        </AdminSectionCard>

        <AdminSectionCard
          title="access & interests"
          icon="key"
          description="the channel state and who may message whom."
          className="admin-overview-comm"
          actions={
            <Button onClick={() => onSection("access")} testId="overview-open-access">
              open access &amp; interests
            </Button>
          }
        >
          <div className="admin-stat-grid">
            <div className="admin-stat">
              <span className="admin-stat-value">{summary.channelEnabled ? "on" : "off"}</span>
              <span className="admin-stat-label">channel</span>
            </div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.accessCells}</span><span className="admin-stat-label">access pairs</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.interestCells}</span><span className="admin-stat-label">interest pairs</span></div>
            <div className="admin-stat"><span className="admin-stat-value">{summary.neverShare}</span><span className="admin-stat-label">never share</span></div>
          </div>
        </AdminSectionCard>
      </div>
      )}
    </div>
  );
}
