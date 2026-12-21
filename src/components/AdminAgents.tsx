// Agents: the console's directory of agent identities. One list, one detail beside it: profile,
// runtime & onboarding, and trust. Adding an agent is one focused dialog; the list itself is for
// finding and comparing, not for holding a permanently open form.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AdminAgents as AdminAgentsResponse, AdminEnrollmentState, AdminRuntime, A2AConsole, AgentProfile, EnrollmentLink } from "../types";
import {
  acceptRuntime,
  createAgent,
  createEnrollment,
  disableRuntime,
  dismissRuntime,
  getA2AConsole,
  listAgents,
  setAgentServiceAccount,
  updateAgentProfile,
} from "../lib/admin";
import { Icon } from "../ui/Icon";
import { SwitchRow } from "../ui/Switch";
import { EmptyState, InlineNotice, LoadingState } from "../ui/Feedback";
import { Button } from "../ui/primitives";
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
  serviceAccount?: boolean;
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

export function AdminAgents() {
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
        ...(agent.serviceAccount ? { serviceAccount: true } : {}),
        ...(agent.deploymentToken ? { deploymentToken: true } : {}),
        ...(fleetEntry ? { online: fleetEntry.online, profile: fleetEntry.profile } : {}),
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

  const setTrust = (serviceAccount: boolean) =>
    run(async () => {
      if (selected) await setAgentServiceAccount(selected.id, serviceAccount);
    }, serviceAccount ? "service account granted" : "service account revoked");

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
  const presenceOf = (row: RosterRow): "on" | "off" => (row.online === true ? "on" : "off");
  const runtimeLabel = (row: RosterRow): { text: string; tone: "accent" | "warn" | "muted" } => {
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
                    }}
                    title={row.name}
                    subtitle={`${row.id}${row.profile?.role ? ` · ${row.profile.role}` : ""}`}
                    badges={
                      <>
                        {row.serviceAccount && <AdminBadge tone="accent">service account</AdminBadge>}
                        <AdminBadge tone={state.tone}>{state.text}</AdminBadge>
                      </>
                    }
                    selected={selected?.id === row.id}
                    onClick={() => {
                      setSelectedId(row.id);
                      setLink(undefined);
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
                    {selected.serviceAccount && <AdminBadge tone="accent">service account</AdminBadge>}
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

              <AdminSection
                title="runtime & onboarding"
                icon="cpu"
                description={
                  selected.deploymentToken
                    ? "This account is named by the deployment's service-account token. It has no runtime and needs no onboarding link."
                    : selected.source === "deployment"
                      ? "This agent is declared in the deployment roster; its runtime is managed by the deployment and it needs no onboarding link."
                      : "A one-time onboarding link lets the agent deploy the plugin, store its runtime credentials at 0600, connect, test its first Aviary call, set its avatar and announce itself in a new Aviary chat."
                }
              >
                {selected.source === "registry" ? (
                  <>
                    {selected.runtimes.length > 0 && (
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
                    )}

                    {selected.enrollment && link?.agentId !== selected.id && (
                      <p className="settings-hint" data-testid={`enroll-state-${selected.id}`}>
                        {enrollmentNote(selected)}
                      </p>
                    )}

                    {!active && live.length === 0 && (
                      <div className="admin-form-actions">
                        <Button
                          variant="primary"
                          disabled={busy}
                          onClick={() => void makeLink(selected.id)}
                          testId={`enroll-${selected.id}`}
                        >
                          {selected.enrollment ? "new onboarding link" : "create onboarding link"}
                        </Button>
                      </div>
                    )}

                    {link?.agentId === selected.id && (
                      <div className="agent-admin-link" aria-label="agent onboarding link">
                        <p className="settings-hint">
                          temporary, single-use, expires {new Date(link.expiresAt).toLocaleString()}. give
                          this link to the agent; it installs the plugin first, then claims the link for
                          runtime credentials at 0600, connects, tests its first Aviary call, sets its
                          avatar and announces itself in a new Aviary chat with the administrator. a
                          failed install leaves the link unused so it can be retried.
                        </p>
                        <input readOnly value={link.link} aria-label="agent onboarding link" data-testid="enroll-link" />
                        <div className="admin-form-actions">
                          <Button onClick={() => void copy(link.link)} testId="enroll-copy">
                            <Icon name="check" size={13} />
                            copy link
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                ) : (
                  <p className="settings-hint">
                    {selected.deploymentToken
                      ? "The token's trust is the service account switch below."
                      : "Runtime status is shown on its avatar and badges."}
                  </p>
                )}
              </AdminSection>

              <AdminSection
                title="service account"
                icon="key"
                description="A trusted agent administers Aviary through the admin API with the token it already holds: it sets access & interests, profiles, agents and grants. People, sign-in links and this trust switch stay with human administrators."
              >
                <SwitchRow
                  label={`${selected.name} is a service account`}
                  checked={Boolean(selected.serviceAccount)}
                  disabled={busy}
                  onChange={(next) => void setTrust(next)}
                  ariaLabel={`${selected.name} is a service account`}
                  testId="agent-service-account"
                />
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
