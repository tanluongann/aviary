// Users and grants: who exists and which agents each person may open, message, approve or manage.
// Built from the same directory parts as Agents — list + search + focused create dialog + detail
// sections — so running people and running agents feel like one console.

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import type { AdminPeople, AdminPerson, A2AConsole, Capability, SignInLink } from "../types";
import { createPasskeyLink, createPerson, getA2AConsole, listPeople, removePerson, setGrant, updatePerson } from "../lib/admin";
import { Avatar } from "../ui/Avatar";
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

const CAPS: { key: Capability; label: string }[] = [
  { key: "read", label: "open" },
  { key: "send", label: "message" },
  { key: "decide", label: "approve" },
  { key: "admin", label: "manage" },
];

interface Draft {
  name: string;
  email: string;
  emailVerified: boolean;
  role: "admin" | "member";
}

interface SignInState extends Partial<SignInLink> {
  personId: string;
  error?: string;
}

const draftOf = (person: AdminPerson): Draft => ({
  name: person.name,
  email: person.email ?? "",
  emailVerified: person.emailVerified,
  role: person.role,
});

const presenceOf = (person: AdminPerson): "on" | "off" =>
  person.status === "active" && person.online === true ? "on" : "off";

export function PeoplePage({
  onClose,
  embedded = false,
  onOpenAccess,
}: {
  onClose: () => void;
  embedded?: boolean;
  onOpenAccess?: () => void;
}) {
  const [data, setData] = useState<AdminPeople>();
  const [consoleData, setConsoleData] = useState<A2AConsole>();
  const [selectedId, setSelectedId] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string>();
  const [newId, setNewId] = useState("");
  const [newName, setNewName] = useState("");
  const [newEmail, setNewEmail] = useState("");
  const [newRole, setNewRole] = useState<"admin" | "member">("member");
  const [newAgents, setNewAgents] = useState<string[]>([]);
  const [signInState, setSignInState] = useState<SignInState>();
  const [passkeyBusy, setPasskeyBusy] = useState(false);
  const draftFor = useRef<string>();

  const load = useCallback(async () => {
    try {
      const [next, matrix] = await Promise.all([
        listPeople(),
        getA2AConsole().catch(() => undefined),
      ]);
      setData(next);
      setConsoleData(matrix);
      setSelectedId((current) =>
        current && next.people.some((person) => person.id === current) ? current : next.people[0]?.id,
      );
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

  const people = data?.people ?? [];
  const visiblePeople = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return people;
    return people.filter((person) =>
      [person.id, person.name, person.email ?? "", person.role]
        .some((value) => value.toLowerCase().includes(query)),
    );
  }, [people, search]);

  const selected = people.find((person) => person.id === selectedId) ?? people[0];
  const draftDirty = Boolean(
    selected &&
      draft &&
      (draft.name !== selected.name ||
        draft.email !== (selected.email ?? "") ||
        draft.emailVerified !== selected.emailVerified ||
        draft.role !== selected.role),
  );
  const activeAdmins = people.filter((person) => person.role === "admin" && person.status === "active");
  const lastActiveAdmin = Boolean(
    selected && selected.role === "admin" && selected.status === "active" && activeAdmins.length <= 1,
  );

  useEffect(() => {
    if (!selected) {
      draftFor.current = undefined;
      setDraft(undefined);
      return;
    }
    // The 5 s presence poll replaces `data`; never reset the form while the same person stays selected.
    if (draftFor.current === selected.id) return;
    draftFor.current = selected.id;
    setDraft(draftOf(selected));
  }, [selectedId, data]);

  const toggleCap = async (agentId: string, cap: Capability) => {
    if (!selected || busy) return;
    const current = selected.grants.find((grant) => grant.agentId === agentId)?.caps ?? [];
    const next = current.includes(cap) ? current.filter((entry) => entry !== cap) : [...current, cap];
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await setGrant(agentId, selected.id, next);
      await load();
      setNotice("saved");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const save = async () => {
    if (!selected || !draft || busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await updatePerson(selected.id, {
        name: draft.name,
        email: draft.email,
        emailVerified: draft.emailVerified,
        role: draft.role,
      });
      await load();
      setNotice("saved");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const setActive = async (active: boolean) => {
    if (!selected || busy) return;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await updatePerson(selected.id, { status: active ? "active" : "disabled" });
      await load();
      setNotice(active ? "user enabled" : "user disabled");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const removeSelected = async () => {
    if (!selected || busy) return;
    const personId = selected.id;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await removePerson(personId);
      setConfirmRemove(false);
      if (signInState?.personId === personId) setSignInState(undefined);
      await load();
      setNotice("user removed");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const copy = async (value: string) => {
    try {
      await navigator.clipboard?.writeText(value);
      setNotice("copied");
    } catch {
      setError("could not use the clipboard; select the text instead");
    }
  };

  const makePasskeyLink = async () => {
    if (!selected || passkeyBusy) return;
    const personId = selected.id;
    setPasskeyBusy(true);
    setSignInState(undefined);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await createPasskeyLink(personId);
      setSignInState({ personId, ...result });
      if (result.emailed && result.to) setNotice(`sign-in link sent to ${result.to}`);
      await load();
    } catch (cause) {
      setSignInState({ personId, error: String((cause as Error)?.message ?? cause) });
    } finally {
      setPasskeyBusy(false);
    }
  };

  const openCreate = () => {
    setNewId("");
    setNewName("");
    setNewEmail("");
    setNewRole("member");
    setNewAgents([]);
    setCreateError(undefined);
    setCreateOpen(true);
  };

  const closeCreate = () => {
    if (busy) return;
    setCreateOpen(false);
    setCreateError(undefined);
  };

  const toggleNewAgent = (agentId: string) =>
    setNewAgents((current) =>
      current.includes(agentId) ? current.filter((entry) => entry !== agentId) : [...current, agentId],
    );

  const add = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const id = (newId.trim() || slugify(newName)).toLowerCase();
    const email = newEmail.trim().toLowerCase();
    if (!id || !newName.trim()) {
      setCreateError("a name is required (an id is generated from it, or enter one)");
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setCreateError("a valid email is required — the sign-in link is sent there");
      return;
    }
    setBusy(true);
    setCreateError(undefined);
    setError(undefined);
    setNotice(undefined);
    try {
      const { person, signInLink, signInLinkError } = await createPerson({
        id,
        name: newName.trim(),
        email,
        role: newRole,
        ...(newAgents.length ? { agents: newAgents.map((agentId) => ({ agentId })) } : {}),
        sendSignInLink: true,
      });
      setCreateOpen(false);
      setNewId("");
      setNewName("");
      setNewEmail("");
      setNewRole("member");
      setNewAgents([]);
      setSearch("");
      setSelectedId(person.id);
      await load();
      if (signInLink) setSignInState({ personId: person.id, ...signInLink });
      if (signInLinkError) setSignInState({ personId: person.id, error: signInLinkError });
      if (signInLink?.emailed) {
        setNotice(`user added — sign-in link sent to ${signInLink.to ?? email}`);
      } else if (signInLink) {
        setNotice("user added — sign-in link ready to copy");
      } else {
        setNotice("user added");
      }
    } catch (cause) {
      setCreateError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const page = (
    <div className={`admin-page${embedded ? " admin-page-fill" : ""}`} data-testid="people">
      <AdminPageHead
        title="users"
        subtitle="people, roles and agent access"
        actions={
          <>
            {!embedded && (
              <Button onClick={onClose} ariaLabel="close users" testId="people-close">
                <Icon name="close" size={15} />
              </Button>
            )}
            <Button variant="primary" onClick={openCreate} testId="new-person-open">
              <Icon name="plus" size={14} />
              add user
            </Button>
          </>
        }
      />

      {(error || notice) && (
        <div className="admin-toast-layer">
          {error && <InlineNotice tone="danger">{error}</InlineNotice>}
          {notice && <InlineNotice tone="info">{notice}</InlineNotice>}
        </div>
      )}

      {!data ? (
        <LoadingState>loading…</LoadingState>
      ) : people.length === 0 ? (
        <EmptyState
          title="No users yet"
          description="add a person to sign in"
          action={
            <Button variant="primary" onClick={openCreate} testId="new-person-empty">
              <Icon name="plus" size={14} />
              add user
            </Button>
          }
          testId="admin-users-empty"
        />
      ) : (
        <AdminSplit>
          <AdminListPanel
            label="users list"
            search={search}
            onSearch={setSearch}
            placeholder="search users"
            searchTestId="admin-user-search"
            count={visiblePeople.length}
          >
            {visiblePeople.length === 0 ? (
              <div className="admin-list-empty">
                <p>No users match “{search}”.</p>
                <Button variant="quiet" onClick={() => setSearch("")}>
                  clear search
                </Button>
              </div>
            ) : (
              visiblePeople.map((person) => (
                <AdminListRow
                  key={person.id}
                  avatar={{ name: person.name, seed: person.id, image: person.avatar, kind: "human", admin: person.role === "admin", presence: presenceOf(person) }}
                  title={person.name}
                  subtitle={person.email ?? "no email"}
                  badges={
                    <>
                      {person.status === "disabled" && <AdminBadge tone="muted">disabled</AdminBadge>}
                      {!person.bound && person.invitedAt && <AdminBadge tone="warn">invited</AdminBadge>}
                      {person.status === "active" && (
                        <AdminBadge tone={person.online === true ? "accent" : "muted"}>
                          {person.online === true ? "online" : "offline"}
                        </AdminBadge>
                      )}
                      <AdminBadge tone={person.role === "admin" ? "admin" : "neutral"}>{person.role}</AdminBadge>
                    </>
                  }
                  selected={selected?.id === person.id}
                  onClick={() => {
                    setSelectedId(person.id);
                    setConfirmRemove(false);
                  }}
                  testId={`person-${person.id}`}
                />
              ))
            )}
          </AdminListPanel>

          {selected && draft ? (
            <div className="admin-detail" data-testid="person-editor">
              <AdminDetailHeader
                avatar={{ name: selected.name, seed: selected.id, image: selected.avatar, kind: "human", admin: selected.role === "admin", presence: presenceOf(selected) }}
                title={selected.name}
                meta={
                  <>
                    <span>{selected.id}</span>
                    <span>·</span>
                    <span>{selected.email ?? "no email"}</span>
                    <span>·</span>
                    <span>{selected.bound ? "signed in" : selected.invitedAt ? "invited" : "not signed in"}</span>
                  </>
                }
                badges={
                  <>
                    {selected.status === "disabled" && <AdminBadge tone="muted">disabled</AdminBadge>}
                    {!selected.bound && selected.invitedAt && <AdminBadge tone="warn">invited</AdminBadge>}
                    {selected.status === "active" && (
                      <AdminBadge tone={selected.online === true ? "accent" : "muted"}>
                        {selected.online === true ? "online" : "offline"}
                      </AdminBadge>
                    )}
                    <AdminBadge tone={selected.role === "admin" ? "admin" : "neutral"}>{selected.role}</AdminBadge>
                  </>
                }
              />

              <AdminSection title="profile" icon="people">
                <div className="admin-form-grid">
                  <AdminField label="name" htmlFor="person-name">
                    <input
                      id="person-name"
                      value={draft.name}
                      onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    />
                  </AdminField>
                  <AdminField label="email" htmlFor="person-email">
                    <input
                      id="person-email"
                      type="email"
                      value={draft.email}
                      onChange={(event) => setDraft({ ...draft, email: event.target.value })}
                    />
                  </AdminField>
                  <AdminField label="role" htmlFor="person-role">
                    <select
                      id="person-role"
                      value={draft.role}
                      onChange={(event) =>
                        setDraft({ ...draft, role: event.target.value === "admin" ? "admin" : "member" })
                      }
                    >
                      <option value="member">member</option>
                      <option value="admin">admin</option>
                    </select>
                  </AdminField>
                  <SwitchRow
                    label="email verified"
                    checked={draft.emailVerified}
                    onChange={(next) => setDraft({ ...draft, emailVerified: next })}
                    disabled={busy}
                    ariaLabel="email verified"
                    testId="person-verified"
                    className="is-wide"
                  />
                </div>
                <div className="admin-form-actions">
                  <Button
                    variant="primary"
                    onClick={() => void save()}
                    disabled={busy || !draftDirty}
                    testId="person-save"
                  >
                    save changes
                  </Button>
                  {!selected.bound && <span className="settings-hint">binds on first sign-in</span>}
                </div>
              </AdminSection>

              <AdminAccessSlices
                data={consoleData}
                actor={{
                  kind: "human",
                  id: selected.id,
                  name: selected.name,
                  ...(selected.avatar ? { avatar: selected.avatar } : {}),
                  status: selected.status,
                }}
                onOpenMatrix={onOpenAccess}
              />

              <AdminSection
                title="sign-in"
                icon="key"
                description={
                  selected.email ? "one-time sign-in link" : "add an email first"
                }
              >
                {selected.email && (
                  <>
                    <div className="admin-form-actions">
                      <Button
                        variant={selected.bound ? "ghost" : "primary"}
                        onClick={() => void makePasskeyLink()}
                        disabled={busy || passkeyBusy}
                        testId="person-passkey-link"
                      >
                        send sign-in link
                      </Button>
                    </div>
                    {selected.invitedAt && !selected.bound && (
                      <p className="settings-hint">
                        link sent {new Date(selected.invitedAt).toLocaleString()} · not signed in
                      </p>
                    )}
                    {signInState?.personId === selected.id && (
                      <>
                        {signInState.emailed && (
                          <InlineNotice tone="info">
                            email sent to {signInState.to ?? selected.email} — expires in {signInState.expiresIn}
                          </InlineNotice>
                        )}
                        {!signInState.emailed && signInState.emailError && (
                          <InlineNotice tone="danger">
                            email was not sent: {signInState.emailError}. copy the link below instead.
                          </InlineNotice>
                        )}
                        {!signInState.emailed && !signInState.emailError && signInState.link && (
                          <p className="settings-hint">copy link; expires in {signInState.expiresIn}</p>
                        )}
                        {signInState.error && <InlineNotice tone="danger">{signInState.error}</InlineNotice>}
                        {signInState.link && (
                          <div className="admin-onboarding-link" aria-label="sign-in link">
                            <div className="admin-onboarding-link-head">
                              <span className="admin-onboarding-link-label">sign-in link</span>
                              {signInState.expiresIn && (
                                <AdminBadge tone="warn">one time · expires in {signInState.expiresIn}</AdminBadge>
                              )}
                            </div>
                            <input
                              readOnly
                              value={signInState.link}
                              aria-label="sign-in link"
                              data-testid="passkey-link"
                            />
                            <div className="admin-form-actions">
                              <Button
                                onClick={() => void copy(signInState.link ?? "")}
                                testId="person-passkey-copy"
                              >
                                <Icon name="check" size={13} />
                                copy link
                              </Button>
                            </div>
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </AdminSection>

              <AdminSection
                title="agent access"
                icon="lock"
                description="access capabilities per agent"
              >
                <div className="admin-access-list">
                  {(data?.agents ?? []).map((agent) => {
                    const caps = selected.grants.find((grant) => grant.agentId === agent.id)?.caps ?? [];
                    return (
                      <div className="grant-row" key={agent.id}>
                        <Avatar name={agent.name} seed={agent.id} hue={agent.hue} image={agent.avatar} glyph="robot" />
                        <span className="grant-agent">{agent.name}</span>
                        <div className="grant-caps">
                          {CAPS.map((cap) => (
                            <button
                              key={cap.key}
                              type="button"
                              className={`choice ${caps.includes(cap.key) ? "is-on" : ""}`}
                              aria-pressed={caps.includes(cap.key)}
                              disabled={busy}
                              onClick={() => void toggleCap(agent.id, cap.key)}
                              data-testid={`grant-${agent.id}-${cap.key}`}
                            >
                              {cap.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </AdminSection>

              <AdminSection
                title="status & removal"
                icon="alert"
                description="disable or remove user"
              >
                <SwitchRow
                  label={`${selected.name} is active`}
                  checked={selected.status === "active"}
                  disabled={busy || lastActiveAdmin}
                  onChange={(next) => void setActive(next)}
                  ariaLabel={`${selected.name} is active`}
                  testId="person-active-toggle"
                />
                {lastActiveAdmin && (
                  <p className="settings-hint">last admin: promote another first</p>
                )}
                <div className="admin-danger-row">
                  {confirmRemove ? (
                    <span className="note-delete-actions" role="group" aria-label="remove user">
                      <span className="note-delete-word">Remove this user?</span>
                      <Button
                        variant="quiet"
                        className="note-delete-cancel"
                        onClick={() => setConfirmRemove(false)}
                        disabled={busy}
                        testId="person-remove-cancel"
                      >
                        cancel
                      </Button>
                      <Button
                        className="note-delete-confirm"
                        onClick={() => void removeSelected()}
                        disabled={busy}
                        testId="person-remove-confirm"
                      >
                        {busy ? "removing…" : "remove"}
                      </Button>
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="content-home-close"
                      onClick={() => setConfirmRemove(true)}
                      disabled={busy || lastActiveAdmin}
                      data-testid="person-remove"
                    >
                      <Icon name="trash" size={11} />
                      remove user
                    </button>
                  )}
                  <p className="settings-hint">removes user and all access</p>
                </div>
              </AdminSection>
            </div>
          ) : (
            <div className="admin-detail">
              <EmptyState
                title="Select a user"
                description="select a user to edit"
              />
            </div>
          )}
        </AdminSplit>
      )}

      {createOpen && (
        <AdminDialog title="add user" onClose={closeCreate} testId="new-person-dialog">
          <form className="admin-dialog-form" onSubmit={add} aria-label="add a user">
            <AdminField label="name" htmlFor="new-person-name">
              <input
                id="new-person-name"
                value={newName}
                autoFocus
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Blair Quinn"
                data-testid="new-person-name"
              />
            </AdminField>
            <AdminField
              label="id"
              htmlFor="new-person-id"
              hint={`optional; defaults to ${newId.trim() || slugify(newName) || "name"}`}
            >
              <input
                id="new-person-id"
                value={newId}
                onChange={(event) => setNewId(event.target.value)}
                placeholder="blair"
                data-testid="new-person-id"
              />
            </AdminField>
            <div className="admin-form-grid">
              <AdminField label="email" htmlFor="new-person-email" hint="receives the sign-in link">
                <input
                  id="new-person-email"
                  type="email"
                  value={newEmail}
                  onChange={(event) => setNewEmail(event.target.value)}
                  placeholder="name@example.com"
                  data-testid="new-person-email"
                />
              </AdminField>
              <AdminField label="role" htmlFor="new-person-role">
                <select
                  id="new-person-role"
                  value={newRole}
                  onChange={(event) => setNewRole(event.target.value === "admin" ? "admin" : "member")}
                  aria-label="new person role"
                  data-testid="new-person-role"
                >
                  <option value="member">member</option>
                  <option value="admin">admin</option>
                </select>
              </AdminField>
            </div>
            <AdminField
              label="agents"
              htmlFor="new-person-agents"
              hint="initial access; edit later"
              wide
            >
              {(data?.agents ?? []).length === 0 ? (
                <p id="new-person-agents" className="settings-hint">no agents yet</p>
              ) : (
                <div id="new-person-agents" className="admin-agent-picks" data-testid="new-person-agents">
                  {(data?.agents ?? []).map((agent) => (
                    <label className="admin-check" key={agent.id}>
                      <input
                        type="checkbox"
                        checked={newAgents.includes(agent.id)}
                        onChange={() => toggleNewAgent(agent.id)}
                        data-testid={`new-person-agent-${agent.id}`}
                      />
                      <span>{agent.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </AdminField>
            {createError && <InlineNotice tone="danger">{createError}</InlineNotice>}
            <div className="admin-dialog-actions">
              <Button variant="quiet" onClick={closeCreate} disabled={busy}>
                cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy} testId="new-person-add">
                add &amp; send sign-in link
              </Button>
            </div>
          </form>
        </AdminDialog>
      )}
    </div>
  );

  return embedded ? (
    page
  ) : (
    <section className="admin-page-standalone" aria-label="users">{page}</section>
  );
}
