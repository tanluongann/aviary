// Agents: the console's directory of agent identities. One list, one detail beside it: profile,
// runtime & onboarding, and trust. Adding an agent is one focused dialog; the list itself is for
// finding and comparing, not for holding a permanently open form.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type {
  AdminAgents as AdminAgentsResponse,
  AdminEnrollmentState,
  AdminRuntime,
  A2AConsole,
  AgentProfile,
  EnrollmentLink,
} from "../types";
import {
  acceptRuntime,
  createAgent,
  createEnrollment,
  disableRuntime,
  dismissRuntime,
  getA2AConsole,
  listAgents,
  removeAgent,
  setAgentAdmin,
  setAgentStatus,
  updateAgentProfile,
} from "../lib/admin";
import { Icon } from "../ui/Icon";
import { SwitchRow } from "../ui/Switch";
import { EmptyState, InlineNotice, LoadingState } from "../ui/Feedback";
import { Button } from "../ui/primitives";
import { AdminAccessSlices } from "./AdminAccessSlices";
import {
  AdminBadge,
  AdminDetailHeader,
  AdminDialog,
  AdminField,
  AdminListPanel,
  AdminListRow,
  AdminPageHead,
  AdminSection,
  AdminSplit,
  slugify,
} from "./AdminUI";

const splitList = (value: string): string[] =>
  value
    .split(/[,\n]/)
    .map((item) => item.trim())
    .filter(Boolean);

const listText = (value: unknown): string =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string").join(", ") : "";

interface RosterRow {
  id: string;
  name: string;
  hue?: number;
  avatar?: string;
  source: "deployment" | "registry";
  status: "active" | "disabled";
  runtimes: AdminRuntime[];
  enrollment?: AdminEnrollmentState;
  admin?: boolean;
  deploymentToken?: boolean;
  online?: boolean;
  profile?: AgentProfile;
}

const emptyProfile = (id: string): AgentProfile => ({
  id,
  role: "",
  introduction: "",
  skills: [],
  expertise: [],
});

const enrollmentNote = (row: RosterRow): string | undefined => {
  const enrollment = row.enrollment;
  if (!enrollment) return undefined;
  if (enrollment.status === "ready") {
    return `onboarding link waiting for the agent — expires ${new Date(enrollment.expiresAt).toLocaleString()}`;
  }
  if (enrollment.status === "expired") {
    return `last onboarding link expired ${new Date(enrollment.expiresAt).toLocaleString()}`;
  }
  if (enrollment.status === "used") {
    return `last onboarding link was used${enrollment.usedAt ? ` ${new Date(enrollment.usedAt).toLocaleString()}` : ""}`;
  }
  return "last onboarding link was replaced";
};

const onboardingCommand = (link: string) =>
  `d=$(mktemp -d) && curl -fsSL ${window.location.origin}/api/onboarding/enroll.mjs -o "$d/enroll.mjs" && node "$d/enroll.mjs" ${JSON.stringify(link)}; rm -rf "$d"`;

/** The onboarding phases an admin can see: link, claim, connection, then the agent's follow-through. */
function OnboardingSteps({ row, note }: { row: RosterRow; note?: string }) {
  const linked = Boolean(row.enrollment) || row.runtimes.length > 0;
  const claimed = row.enrollment?.status === "used" || row.runtimes.length > 0;
  const active = row.runtimes.some((runtime) => runtime.status === "active");
  const connected = row.status === "active" && active && row.online === true;
  const steps = [
    {
      done: linked,
      title: "onboarding link",
      detail: linked ? (note ?? "one-time link ready") : "create a one-time link for the agent",
    },
    {
      done: claimed,
      title: "plugin installed & claimed",
      detail: claimed
        ? "plugin installed; runtime credentials stored at 0600"
        : "the agent installs the plugin first, then claims the link",
    },
    {
      done: connected,
      title: "connected",
      detail: connected
        ? "the plugin is connected over the runtime channel"
        : active
          ? "runtime is active — waiting for the plugin channel"
          : "restart the harness profile so the plugin opens the runtime channel",
    },
    {
      done: connected && Boolean(row.avatar),
      title: "test, avatar & announce",
      detail:
        "the onboarding page walks the agent through the directory test, setting aviary-theme.json and announcing itself in a new Aviary chat",
    },
  ];
  return (
    <ol className="admin-onboarding-steps" data-testid="onboarding-steps">
      {steps.map((step) => (
        <li key={step.title} className={`admin-onboarding-step${step.done ? " is-done" : ""}`}>
          <span className="admin-onboarding-mark" aria-hidden="true">
            <Icon name={step.done ? "check" : "dot"} size={11} />
          </span>
          <span className="admin-onboarding-step-text">
            <span className="admin-onboarding-step-title">{step.title}</span>
            <span className="admin-onboarding-step-detail">{step.detail}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

export function AdminAgents({ onOpenAccess }: { onOpenAccess?: () => void } = {}) {
  const [consoleData, setConsoleData] = useState<A2AConsole>();
  const [adminData, setAdminData] = useState<AdminAgentsResponse>();
  const [selectedId, setSelectedId] = useState<string>();
  const [profileDraft, setProfileDraft] = useState({ role: "", introduction: "", skills: "", expertise: "" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [link, setLink] = useState<EnrollmentLink & { agentId: string }>();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string>();
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const draftFor = useRef<string>();

  const load = useCallback(async () => {
    try {
      const [nextConsole, nextAdmin] = await Promise.all([getA2AConsole(), listAgents()]);
      setConsoleData(nextConsole);
      setAdminData(nextAdmin);
      setError(undefined);
      const ids = new Set([
        ...nextAdmin.agents.map((agent) => agent.id),
        ...nextConsole.agents.map((agent) => agent.id),
      ]);
      const sorted = [...ids].sort((a, b) => a.localeCompare(b));
      setSelectedId((current) => (current && ids.has(current) ? current : sorted[0]));
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), 5000);
    return () => clearInterval(timer);
  }, [load]);

  const rows = useMemo<RosterRow[]>(() => {
    const byId = new Map<string, RosterRow>();
    for (const agent of adminData?.agents ?? []) {
      const fleetEntry = consoleData?.agents.find((entry) => entry.id === agent.id);
      byId.set(agent.id, {
        id: agent.id,
        name: agent.name,
        ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
        ...(agent.avatar ? { avatar: agent.avatar } : {}),
        source: agent.source,
        status: agent.status,
        runtimes: agent.runtimes,
        ...(agent.enrollment ? { enrollment: agent.enrollment } : {}),
        ...(agent.admin ? { admin: true } : {}),
        ...(agent.deploymentToken ? { deploymentToken: true } : {}),
        ...(agent.profile ? { profile: agent.profile } : {}),
        ...(fleetEntry ? { online: fleetEntry.online, ...(fleetEntry.profile ? { profile: fleetEntry.profile } : {}) } : {}),
      });
    }
    for (const agent of consoleData?.agents ?? []) {
      const existing = byId.get(agent.id);
      if (existing) {
        existing.online = agent.online;
        existing.profile = agent.profile;
        if (existing.hue === undefined && agent.hue !== undefined) existing.hue = agent.hue;
        if (!existing.avatar && agent.avatar) existing.avatar = agent.avatar;
      } else {
        byId.set(agent.id, {
          id: agent.id,
          name: agent.name,
          ...(agent.hue !== undefined ? { hue: agent.hue } : {}),
          ...(agent.avatar ? { avatar: agent.avatar } : {}),
          source: "deployment",
          status: "active",
          runtimes: [],
          online: agent.online,
          profile: agent.profile,
        });
      }
    }
    return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name));
  }, [adminData, consoleData]);

  const visibleRows = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return rows;
    return rows.filter((row) =>
      [row.id, row.name, row.profile?.role ?? "", row.profile?.introduction ?? "", ...(row.profile?.skills ?? []), ...(row.profile?.expertise ?? [])]
        .some((value) => value.toLowerCase().includes(query)),
    );
  }, [rows, search]);

  const selected = rows.find((row) => row.id === selectedId);
  const selectedProfile = selected?.profile ?? (selected ? emptyProfile(selected.id) : undefined);
  // Initialize the profile form when a different agent is selected; a 5 s poll must never overwrite
  // what the admin is typing.
  useEffect(() => {
    if (!selected || !selectedProfile) return;
    if (draftFor.current === selected.id) return;
    draftFor.current = selected.id;
    setProfileDraft({
      role: selectedProfile.role ?? "",
      introduction: selectedProfile.introduction ?? "",
      skills: listText(selectedProfile.skills),
      expertise: listText(selectedProfile.expertise),
    });
  }, [selected?.id, selectedProfile]);

  const profileDirty = Boolean(
    selected &&
      selectedProfile &&
      (profileDraft.role !== (selectedProfile.role ?? "") ||
        profileDraft.introduction !== (selectedProfile.introduction ?? "") ||
        profileDraft.skills !== listText(selectedProfile.skills) ||
        profileDraft.expertise !== listText(selectedProfile.expertise)),
  );

  const run = async (work: () => Promise<void>, done: string) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await work();
      await load();
      setNotice(done);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const saveProfile = () =>
    run(async () => {
      if (!selected) return;
      await updateAgentProfile(selected.id, {
        role: profileDraft.role,
        introduction: profileDraft.introduction,
        skills: splitList(profileDraft.skills),
        expertise: splitList(profileDraft.expertise),
      });
      draftFor.current = selected.id;
    }, "profile saved");

  const openCreate = () => {
    setNewId("");
    setNewName("");
    setCreateError(undefined);
    setCreateOpen(true);
  };

  const closeCreate = () => {
    if (busy) return;
    setCreateOpen(false);
    setCreateError(undefined);
  };

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const id = (newId.trim() || slugify(newName)).toLowerCase();
    if (!id || !newName.trim()) {
      setCreateError("a name is required (an id is generated from it, or enter one)");
      return;
    }
    setBusy(true);
    setCreateError(undefined);
    setError(undefined);
    setNotice(undefined);
    try {
      const { agent } = await createAgent({ id, name: newName.trim() });
      setCreateOpen(false);
      setNewId("");
      setNewName("");
      setSearch("");
      draftFor.current = undefined;
      setSelectedId(agent.id);
      let linkCreated = false;
      let linkFailure;
      try {
        const created = await createEnrollment(agent.id);
        setLink({ ...created, agentId: agent.id });
        linkCreated = true;
      } catch (linkError) {
        linkFailure = String((linkError as Error)?.message ?? linkError);
      }
      await load();
      if (linkCreated) {
        setNotice("agent created — onboarding link ready");
      } else {
        setNotice("agent created");
        if (linkFailure) setError(`the onboarding link could not be created: ${linkFailure}`);
      }
    } catch (cause) {
      setCreateError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const setAdmin = (admin: boolean) =>
    run(async () => {
      if (selected) await setAgentAdmin(selected.id, admin);
    }, admin ? "agent admin granted" : "agent admin revoked");

  const setActive = (active: boolean) =>
    run(async () => {
      if (!selected) return;
      await setAgentStatus(selected.id, active ? "active" : "disabled");
      if (!active) setLink(undefined);
    }, active ? "agent enabled" : "agent disabled");

  const removeSelected = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await removeAgent(selected.id);
      setConfirmRemove(false);
      setLink(undefined);
      draftFor.current = undefined;
      await load();
      setNotice("agent removed");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const makeLink = (agentId: string) =>
    run(async () => {
      const created = await createEnrollment(agentId);
      setLink({ ...created, agentId });
    }, "onboarding link created — give it to the agent");

  const act = (runtimeId: string, action: "accept" | "dismiss" | "disable") =>
    run(async () => {
      if (action === "accept") await acceptRuntime(runtimeId);
      else if (action === "dismiss") await dismissRuntime(runtimeId);
      else await disableRuntime(runtimeId);
      if (action === "dismiss" || action === "disable") setLink(undefined);
    }, action === "accept" ? "runtime accepted" : action === "dismiss" ? "runtime dismissed" : "runtime disabled");

  const copy = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setNotice("copied");
    } catch {
      setError("could not use the clipboard; select the text instead");
    }
  };

  const live = selected?.runtimes.filter((runtime) => runtime.status !== "disabled") ?? [];
  const active = selected?.runtimes.some((runtime) => runtime.status === "active") ?? false;
  const presenceOf = (row: RosterRow): "on" | "off" =>
    row.status === "active" && row.online === true ? "on" : "off";
  const runtimeLabel = (row: RosterRow): { text: string; tone: "accent" | "warn" | "muted" } => {
    if (row.status === "disabled") return { text: "disabled", tone: "muted" };
    if (row.deploymentToken) return { text: "no runtime", tone: "muted" };
    if (row.source === "deployment") {
      return row.online === true
        ? { text: "online", tone: "accent" }
        : { text: "offline", tone: "muted" };
    }
    if (row.runtimes.some((runtime) => runtime.status === "active")) {
      return row.online === true
        ? { text: "online", tone: "accent" }
        : { text: "offline", tone: "muted" };
    }
    if (row.runtimes.some((runtime) => runtime.status === "pending")) return { text: "pending runtime", tone: "warn" };
    if (row.enrollment?.status === "ready") return { text: "link ready", tone: "warn" };
    return { text: "needs setup", tone: "muted" };
  };

  const loading = !consoleData || !adminData;

  return (
    <div className="admin-page admin-page-fill" data-testid="admin-agents">
      <AdminPageHead
        title="agents"
        subtitle="Agent identities, directory profiles, runtimes and onboarding."
        actions={
          <Button variant="primary" onClick={openCreate} testId="new-agent-open">
            <Icon name="plus" size={14} />
            add agent
          </Button>
        }
      />

      {error && <InlineNotice tone="danger">{error}</InlineNotice>}
      {notice && <InlineNotice tone="info">{notice}</InlineNotice>}

      {loading ? (
        <LoadingState>reading the roster…</LoadingState>
      ) : rows.length === 0 ? (
        <EmptyState
          title="No agents yet"
          description="Create an agent identity, then give it a one-time onboarding link so its harness can join Aviary."
          action={
            <Button variant="primary" onClick={openCreate} testId="new-agent-empty">
              <Icon name="plus" size={14} />
              add agent
            </Button>
          }
          testId="admin-agents-empty"
        />
      ) : (
        <AdminSplit>
          <AdminListPanel
            label="agents list"
            search={search}
            onSearch={setSearch}
            placeholder="search agents"
            searchTestId="admin-agent-search"
            count={visibleRows.length}
          >
            {visibleRows.length === 0 ? (
              <div className="admin-list-empty">
                <p>No agents match “{search}”.</p>
                <Button variant="quiet" onClick={() => setSearch("")}>
                  clear search
                </Button>
              </div>
            ) : (
              visibleRows.map((row) => {
                const state = runtimeLabel(row);
                return (
                  <AdminListRow
                    key={row.id}
                    avatar={{
                      name: row.name,
                      seed: row.id,
                      hue: row.hue,
                      image: row.avatar,
                      presence: presenceOf(row),
                      admin: row.admin,
                    }}
                    title={row.name}
                    subtitle={`${row.id}${row.profile?.role ? ` · ${row.profile.role}` : ""}`}
                    badges={
                      <>
                        {row.admin && <AdminBadge tone="accent">admin</AdminBadge>}
                        <AdminBadge tone={state.tone}>{state.text}</AdminBadge>
                      </>
                    }
                    selected={selected?.id === row.id}
                    onClick={() => {
                      setSelectedId(row.id);
                      setLink(undefined);
                      setConfirmRemove(false);
                    }}
                    testId={`agent-row-${row.id}`}
                  />
                );
              })
            )}
          </AdminListPanel>

          {selected ? (
            <div className="admin-detail" data-testid="agent-editor">
              <AdminDetailHeader
                avatar={{
                  name: selected.name,
                  seed: selected.id,
                  hue: selected.hue,
                  image: selected.avatar,
                  presence: presenceOf(selected),
                  admin: selected.admin,
                }}
                title={selected.name}
                meta={
                  <>
                    <span>{selected.id}</span>
                    <span>·</span>
                    <span>{selected.source === "registry" ? "registry" : "deployment"}</span>
                    {selected.profile?.role && (
                      <>
                        <span>·</span>
                        <span>{selected.profile.role}</span>
                      </>
                    )}
                  </>
                }
                badges={
                  <>
                    <AdminBadge tone={runtimeLabel(selected).tone}>{runtimeLabel(selected).text}</AdminBadge>
                    {selected.admin && <AdminBadge tone="accent">tenant admin</AdminBadge>}
                  </>
                }
              />

              <AdminSection
                title="profile"
                icon="people"
                description="The directory profile peers receive with aviary agents and the AgentCard — never private memory or persona."
              >
                <div className="admin-form-grid">
                  <AdminField label="role" htmlFor="a2a-profile-role" wide>
                    <input
                      id="a2a-profile-role"
                      value={profileDraft.role}
                      onChange={(event) => setProfileDraft({ ...profileDraft, role: event.target.value })}
                      placeholder="infrastructure agent — homelab, fleet ops"
                      data-testid="profile-role"
                    />
                  </AdminField>
                  <AdminField label="skills" htmlFor="a2a-profile-skills" hint="comma separated">
                    <input
                      id="a2a-profile-skills"
                      value={profileDraft.skills}
                      onChange={(event) => setProfileDraft({ ...profileDraft, skills: event.target.value })}
                      placeholder="homelab-vm-provisioning, tailscale, observability"
                      data-testid="profile-skills"
                    />
                  </AdminField>
                  <AdminField label="expertise" htmlFor="a2a-profile-expertise" hint="comma separated">
                    <input
                      id="a2a-profile-expertise"
                      value={profileDraft.expertise}
                      onChange={(event) => setProfileDraft({ ...profileDraft, expertise: event.target.value })}
                      placeholder="infrastructure, networking, fleet operations"
                      data-testid="profile-expertise"
                    />
                  </AdminField>
                  <AdminField
                    label="introduction"
                    htmlFor="a2a-profile-intro"
                    hint="what other agents and admins see"
                    wide
                  >
                    <textarea
                      id="a2a-profile-intro"
                      rows={3}
                      value={profileDraft.introduction}
                      onChange={(event) => setProfileDraft({ ...profileDraft, introduction: event.target.value })}
                      placeholder="public-safe summary of what this agent does"
                      data-testid="profile-introduction"
                    />
                  </AdminField>
                </div>
                <div className="admin-form-actions">
                  <Button
                    variant="primary"
                    disabled={busy || !profileDirty}
                    onClick={() => void saveProfile()}
                    testId="profile-save"
                  >
                    save profile
                  </Button>
                </div>
              </AdminSection>

              <AdminAccessSlices
                data={consoleData}
                actor={{
                  kind: "agent",
                  id: selected.id,
                  name: selected.name,
                  ...(selected.hue !== undefined ? { hue: selected.hue } : {}),
                  ...(selected.avatar ? { avatar: selected.avatar } : {}),
                  status: selected.status,
                }}
                onOpenMatrix={onOpenAccess}
              />

              <AdminSection
                title="runtime"
                icon="cpu"
                description={
                  selected.deploymentToken
                    ? "This account is named by the deployment's admin token. It has no runtime."
                    : selected.source === "deployment"
                      ? "This agent is declared in the deployment roster; its runtime is managed by the deployment."
                      : "The harness plugin dials out and keeps one runtime channel to Aviary."
                }
              >
                {selected.source === "registry" ? (
                  selected.runtimes.length > 0 ? (
                    <div className="admin-runtime-list">
                      {selected.runtimes.map((runtime) => (
                        <div className="agent-admin-runtime" key={runtime.id}>
                          <AdminBadge tone={runtime.status === "active" ? "accent" : runtime.status === "pending" ? "warn" : "muted"}>
                            {runtime.status}
                          </AdminBadge>
                          <span className="agent-admin-meta">
                            {runtime.id} ·{" "}
                            {runtime.port > 0
                              ? `${runtime.host}:${runtime.port}${runtime.rpc ? ` · rpc ${runtime.rpc}` : ""}`
                              : runtime.host || "runtime channel"}
                          </span>
                          {runtime.status === "pending" && (
                            <div className="agent-admin-actions">
                              <Button
                                variant="primary"
                                disabled={busy}
                                onClick={() => void act(runtime.id, "accept")}
                                testId={`accept-${runtime.id}`}
                              >
                                accept
                              </Button>
                              <Button
                                disabled={busy}
                                onClick={() => void act(runtime.id, "dismiss")}
                                testId={`dismiss-${runtime.id}`}
                              >
                                dismiss
                              </Button>
                            </div>
                          )}
                          {runtime.status === "active" && (
                            <div className="agent-admin-actions">
                              <Button
                                disabled={busy}
                                onClick={() => void act(runtime.id, "disable")}
                                testId={`disable-${runtime.id}`}
                              >
                                disable
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="settings-hint">
                      {selected.status === "disabled"
                        ? "This agent is disabled; its runtime and tokens are suspended."
                        : "No runtime has connected yet. An onboarding link below installs the plugin and activates it."}
                    </p>
                  )
                ) : (
                  <p className="settings-hint">
                    {selected.deploymentToken
                      ? "Admin access for this account is the admin switch below."
                      : "Runtime status is shown on its avatar and badges."}
                  </p>
                )}
              </AdminSection>

              {selected.source === "registry" && (
                <AdminSection
                  title="onboarding"
                  icon="arrowUp"
                  description="A one-time onboarding link lets the agent deploy its plugin, connect, test its first Aviary call, set its avatar and announce itself in a new Aviary chat with the administrator."
                >
                  <OnboardingSteps row={selected} note={enrollmentNote(selected)} />

                  {selected.enrollment && link?.agentId !== selected.id && (
                    <p className="settings-hint" data-testid={`enroll-state-${selected.id}`}>
                      {enrollmentNote(selected)}
                    </p>
                  )}

                  {!active && live.length === 0 && (
                    <div className="admin-form-actions">
                      <Button
                        variant="primary"
                        disabled={busy || selected.status === "disabled"}
                        onClick={() => void makeLink(selected.id)}
                        testId={`enroll-${selected.id}`}
                      >
                        {selected.enrollment ? "new onboarding link" : "create onboarding link"}
                      </Button>
                      {selected.status === "disabled" && (
                        <span className="settings-hint">enable the agent to create an onboarding link</span>
                      )}
                    </div>
                  )}

                  {link?.agentId === selected.id && (
                    <div className="admin-onboarding-link" aria-label="agent onboarding link">
                      <div className="admin-onboarding-link-head">
                        <span className="admin-onboarding-link-label">onboarding link</span>
                        <AdminBadge tone="warn">one time · expires {new Date(link.expiresAt).toLocaleString()}</AdminBadge>
                      </div>
                      <input readOnly value={link.link} aria-label="agent onboarding link" data-testid="enroll-link" />
                      <div className="admin-form-actions">
                        <Button onClick={() => void copy(link.link)} testId="enroll-copy">
                          <Icon name="check" size={13} />
                          copy link
                        </Button>
                        <Button onClick={() => void copy(onboardingCommand(link.link))} testId="enroll-copy-command">
                          <Icon name="file" size={13} />
                          copy command
                        </Button>
                      </div>
                      <p className="settings-hint">
                        temporary and single-use. give this link to the agent; it installs the plugin first,
                        then claims the link for runtime credentials at 0600, connects, tests its first Aviary
                        call, sets its avatar and announces itself in a new Aviary chat with the administrator.
                        a failed install leaves the link unused so it can be retried.
                      </p>
                    </div>
                  )}
                </AdminSection>
              )}

              <AdminSection
                title="admin access"
                icon="key"
                description="An agent admin holds the tenant admin role and manages Aviary through the console or the admin API with the token it already holds: people, agents, access & interests, profiles and grants. Human and agent admins have the same powers."
              >
                <SwitchRow
                  label={`${selected.name} is an admin`}
                  checked={Boolean(selected.admin)}
                  disabled={busy || selected.status === "disabled"}
                  onChange={(next) => void setAdmin(next)}
                  ariaLabel={`${selected.name} is an admin`}
                  testId="agent-admin"
                />
              </AdminSection>

              <AdminSection
                title="status & removal"
                icon="alert"
                description="Disabling suspends the agent in Aviary and disconnects its runtime without deleting its identity. Removing deletes a registry agent or deployment admin token account with its runtime, onboarding links and grants."
              >
                <SwitchRow
                  label={`${selected.name} is active`}
                  checked={selected.status === "active"}
                  disabled={busy}
                  onChange={(next) => void setActive(next)}
                  ariaLabel={`${selected.name} is active`}
                  testId="agent-active-toggle"
                />
                {selected.source === "registry" || selected.deploymentToken ? (
                  <div className="admin-danger-row">
                    {confirmRemove ? (
                      <span
                        className="note-delete-actions"
                        role="group"
                        aria-label={selected.deploymentToken ? "remove account" : "remove agent"}
                      >
                        <span className="note-delete-word">
                          {selected.deploymentToken ? "Remove this account?" : "Remove this agent?"}
                        </span>
                        <Button
                          variant="quiet"
                          className="note-delete-cancel"
                          onClick={() => setConfirmRemove(false)}
                          disabled={busy}
                          testId="agent-remove-cancel"
                        >
                          cancel
                        </Button>
                        <Button
                          className="note-delete-confirm"
                          onClick={() => void removeSelected()}
                          disabled={busy}
                          testId="agent-remove-confirm"
                        >
                          {busy ? "removing…" : "remove"}
                        </Button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="content-home-close"
                        onClick={() => setConfirmRemove(true)}
                        disabled={busy}
                        data-testid="agent-remove"
                      >
                        <Icon name="trash" size={11} />
                        {selected.deploymentToken ? "remove account" : "remove agent"}
                      </button>
                    )}
                    <p className="settings-hint">
                      {selected.deploymentToken
                        ? "Removes this deployment admin token account from Aviary; its token stops working everywhere. This cannot be undone from the console."
                        : "Removes the agent identity, runtime, onboarding links and grants from Aviary. This cannot be undone."}
                    </p>
                  </div>
                ) : (
                  <p className="settings-hint">
                    This agent comes from the deployment roster. Disable it here, or remove it from the deployment roster.
                  </p>
                )}
              </AdminSection>
            </div>
          ) : (
            <div className="admin-detail">
              <EmptyState
                title="Select an agent"
                description="Choose an agent from the list to edit its profile, runtime or trust."
              />
            </div>
          )}
        </AdminSplit>
      )}

      {createOpen && (
        <AdminDialog title="add agent" onClose={closeCreate} testId="new-agent-dialog">
          <form className="admin-dialog-form" onSubmit={add} aria-label="create an agent">
            <AdminField label="name" htmlFor="new-agent-name">
              <input
                id="new-agent-name"
                value={newName}
                autoFocus
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Scout"
                data-testid="new-agent-name"
              />
            </AdminField>
            <AdminField
              label="id"
              htmlFor="new-agent-id"
              hint={`Optional; defaults to ${newId.trim() || slugify(newName) || "auto from the name"}. For a DSH agent this must match the harness profile name.`}
            >
              <input
                id="new-agent-id"
                value={newId}
                onChange={(event) => setNewId(event.target.value)}
                placeholder="scout"
                data-testid="new-agent-id"
              />
            </AdminField>
            <p className="settings-hint">
              A one-time onboarding link is generated with the agent and shown on its page.
            </p>
            {createError && <InlineNotice tone="danger">{createError}</InlineNotice>}
            <div className="admin-dialog-actions">
              <Button variant="quiet" onClick={closeCreate} disabled={busy}>
                cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy} testId="new-agent-add">
                create agent
              </Button>
            </div>
          </form>
        </AdminDialog>
      )}
    </div>
  );
}
