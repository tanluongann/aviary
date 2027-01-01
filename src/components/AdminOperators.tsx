// External operators: target-issued, scoped service accounts owned by this bridge. They are a
// third identity beside Users and Agents — same directory furniture, same focused invite dialog,
// same list + detail rhythm — but they have no membership, no runtime and no session store.
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import type { AdminOperator, AdminOperators, OperatorScope } from "../types";
import {
  inviteOperator,
  listOperators,
  revokeOperator,
  rotateOperatorToken,
  updateOperator,
} from "../lib/admin";
import { Icon } from "../ui/Icon";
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
} from "./AdminUI";

const SCOPE_ORDER: OperatorScope[] = ["bridge.read", "agents.manage", "fleet.manage", "access.manage"];
const DEFAULT_SCOPE_DETAIL: Record<OperatorScope, string> = {
  "bridge.read": "health, fleet and agent status",
  "agents.manage": "create, rename and enable/disable non-admin agents",
  "fleet.manage": "onboarding links, runtimes and runtime tokens",
  "access.manage": "grants and the access & interests matrix",
};

interface Draft {
  displayName: string;
  homeBridge: string;
  homeAgent: string;
  scopes: OperatorScope[];
  renewDays: string;
}

const draftOf = (operator: AdminOperator): Draft => ({
  displayName: operator.displayName,
  homeBridge: operator.homeBridge ?? "",
  homeAgent: operator.homeAgent ?? "",
  scopes: [...operator.scopes],
  renewDays: "",
});

const sortedScopes = (scopes: OperatorScope[] | string[]) => [...scopes].sort().join(",");

const when = (value?: string | null) => {
  if (!value) return "never";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
};

const statusTone = (status: AdminOperator["status"]) =>
  status === "active"
    ? "accent"
    : status === "invited"
      ? "warn"
      : status === "revoked"
        ? "danger"
        : "muted";

function OperatorBadges({ operator }: { operator: AdminOperator }) {
  return (
    <>
      <AdminBadge tone={statusTone(operator.status)}>{operator.status}</AdminBadge>
      <AdminBadge tone="neutral">{operator.scopes.length} scopes</AdminBadge>
    </>
  );
}

export function AdminOperators() {
  const [data, setData] = useState<AdminOperators>();
  const [selectedId, setSelectedId] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const [search, setSearch] = useState("");
  const [createOpen, setCreateOpen] = useState(false);
  const [createError, setCreateError] = useState<string>();
  const [newName, setNewName] = useState("");
  const [newBridge, setNewBridge] = useState("");
  const [newAgent, setNewAgent] = useState("");
  const [newScopes, setNewScopes] = useState<OperatorScope[]>([...SCOPE_ORDER]);
  const [newExpiry, setNewExpiry] = useState("30");
  const [claim, setClaim] = useState<{ operatorId: string; claimUrl: string; claimExpiresAt: string }>();
  const [rotated, setRotated] = useState<{ operatorId: string; token: string }>();
  const [confirmRotate, setConfirmRotate] = useState(false);
  const [confirmRevoke, setConfirmRevoke] = useState(false);

  const load = useCallback(async () => {
    try {
      const next = await listOperators();
      setData(next);
      setSelectedId((current) =>
        current && next.operators.some((operator) => operator.id === current)
          ? current
          : next.operators[0]?.id,
      );
      setError(undefined);
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const operators = data?.operators ?? [];
  const visible = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return operators;
    return operators.filter((operator) =>
      [
        operator.id,
        operator.displayName,
        operator.homeBridge ?? "",
        operator.homeAgent ?? "",
        operator.status,
        operator.scopes.join(" "),
      ].some((value) => value.toLowerCase().includes(query)),
    );
  }, [operators, search]);

  const selected = operators.find((operator) => operator.id === selectedId) ?? operators[0];
  const locked = !selected || selected.status === "revoked";
  const maxExpiry = data?.defaults?.maxExpiryDays ?? 90;
  const defaultExpiry = data?.defaults?.expiryDays ?? 30;
  const draftDirty = Boolean(
    selected &&
      draft &&
      (draft.displayName !== selected.displayName ||
        draft.homeBridge !== (selected.homeBridge ?? "") ||
        draft.homeAgent !== (selected.homeAgent ?? "") ||
        sortedScopes(draft.scopes) !== sortedScopes(selected.scopes) ||
        draft.renewDays.trim() !== ""),
  );

  useEffect(() => {
    setDraft(selected ? draftOf(selected) : undefined);
    setConfirmRotate(false);
    setConfirmRevoke(false);
  }, [selectedId, data]);

  const toggleScope = (scope: OperatorScope, list: OperatorScope[], set: (next: OperatorScope[]) => void) =>
    set(list.includes(scope) ? list.filter((entry) => entry !== scope) : [...list, scope]);

  const save = async () => {
    if (!selected || !draft || busy || locked) return;
    if (draft.scopes.length === 0) {
      setError("choose at least one scope");
      return;
    }
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const renew = draft.renewDays.trim();
      await updateOperator(selected.id, {
        displayName: draft.displayName.trim(),
        homeBridge: draft.homeBridge.trim(),
        homeAgent: draft.homeAgent.trim(),
        scopes: draft.scopes,
        ...(renew ? { expiresInDays: Number(renew) } : {}),
      });
      await load();
      setNotice("saved");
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

  const openCreate = () => {
    setNewName("");
    setNewBridge("");
    setNewAgent("");
    setNewScopes([...SCOPE_ORDER]);
    setNewExpiry(String(defaultExpiry));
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
    const name = newName.trim();
    if (!name) {
      setCreateError("a display name is required");
      return;
    }
    if (newScopes.length === 0) {
      setCreateError("choose at least one scope");
      return;
    }
    const days = Number(newExpiry);
    if (!Number.isInteger(days) || days < 1 || days > maxExpiry) {
      setCreateError(`expiry must be a whole number from 1 to ${maxExpiry} days`);
      return;
    }
    setBusy(true);
    setCreateError(undefined);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await inviteOperator({
        displayName: name,
        ...(newBridge.trim() ? { homeBridge: newBridge.trim() } : {}),
        ...(newAgent.trim() ? { homeAgent: newAgent.trim() } : {}),
        scopes: newScopes,
        expiresInDays: days,
      });
      setCreateOpen(false);
      setSearch("");
      setSelectedId(result.operator.id);
      setRotated(undefined);
      setClaim({
        operatorId: result.operator.id,
        claimUrl: result.claimUrl,
        claimExpiresAt: result.claimExpiresAt,
      });
      await load();
      setNotice("invitation created — claim link ready to copy");
    } catch (cause) {
      setCreateError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    if (!selected || busy) return;
    const operatorId = selected.id;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await rotateOperatorToken(operatorId);
      setConfirmRotate(false);
      setRotated({ operatorId, token: result.token });
      await load();
      setNotice("token rotated — copy it now");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    if (!selected || busy) return;
    const operatorId = selected.id;
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      await revokeOperator(operatorId);
      setConfirmRevoke(false);
      setConfirmRotate(false);
      setRotated(undefined);
      await load();
      setNotice("operator revoked");
    } catch (cause) {
      setError(String((cause as Error)?.message ?? cause));
    } finally {
      setBusy(false);
    }
  };

  const page = (
    <div className="admin-page admin-page-fill" data-testid="operators">
      <AdminPageHead
        title="operators"
        subtitle="external scoped service accounts"
        testId="operators-page-head"
        actions={
          <Button variant="primary" onClick={openCreate} testId="new-operator-open">
            <Icon name="plus" size={14} />
            invite operator
          </Button>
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
      ) : operators.length === 0 ? (
        <EmptyState
          title="No external operators yet"
          description="invite an agent or service from another bridge"
          action={
            <Button variant="primary" onClick={openCreate} testId="new-operator-empty">
              <Icon name="plus" size={14} />
              invite operator
            </Button>
          }
          testId="admin-operators-empty"
        />
      ) : (
        <AdminSplit>
          <AdminListPanel
            label="operators list"
            search={search}
            onSearch={setSearch}
            placeholder="search operators"
            searchTestId="admin-operator-search"
            count={visible.length}
          >
            {visible.length === 0 ? (
              <div className="admin-list-empty">
                <p>No operators match “{search}”.</p>
                <Button variant="quiet" onClick={() => setSearch("")}>
                  clear search
                </Button>
              </div>
            ) : (
              visible.map((operator) => (
                <AdminListRow
                  key={operator.id}
                  avatar={{ name: operator.displayName, seed: operator.id, kind: "operator" }}
                  title={operator.displayName}
                  subtitle={
                    [operator.homeBridge, operator.homeAgent].filter(Boolean).join(" · ") || "no home bridge"
                  }
                  badges={<OperatorBadges operator={operator} />}
                  selected={selected?.id === operator.id}
                  onClick={() => {
                    setSelectedId(operator.id);
                    setClaim(undefined);
                    setRotated(undefined);
                    setConfirmRotate(false);
                    setConfirmRevoke(false);
                  }}
                  testId={`operator-${operator.id}`}
                />
              ))
            )}
          </AdminListPanel>

          {selected && draft ? (
            <div className="admin-detail" data-testid="operator-editor">
              <AdminDetailHeader
                avatar={{ name: selected.displayName, seed: selected.id, kind: "operator" }}
                title={selected.displayName}
                meta={
                  <>
                    <span>{selected.id}</span>
                    <span>·</span>
                    <span>{selected.homeBridge ?? "no home bridge"}</span>
                    {selected.homeAgent && (
                      <>
                        <span>·</span>
                        <span>{selected.homeAgent}</span>
                      </>
                    )}
                  </>
                }
                badges={<OperatorBadges operator={selected} />}
              />

              {claim?.operatorId === selected.id && (
                <div className="admin-onboarding-link" aria-label="operator claim link">
                  <div className="admin-onboarding-link-head">
                    <span className="admin-onboarding-link-label">claim link</span>
                    <AdminBadge tone="warn">
                      one time · expires {when(claim.claimExpiresAt)}
                    </AdminBadge>
                  </div>
                  <input
                    readOnly
                    value={claim.claimUrl}
                    aria-label="operator claim link"
                    data-testid="operator-claim-link"
                  />
                  <div className="admin-form-actions">
                    <Button onClick={() => void copy(claim.claimUrl)} testId="operator-claim-copy">
                      <Icon name="check" size={13} />
                      copy claim link
                    </Button>
                  </div>
                  <p className="settings-hint">
                    give this to the operator on its home bridge — shown once, cannot be recalled
                  </p>
                </div>
              )}

              {rotated?.operatorId === selected.id && (
                <div className="admin-onboarding-link" aria-label="operator token">
                  <div className="admin-onboarding-link-head">
                    <span className="admin-onboarding-link-label">operator token</span>
                    <AdminBadge tone="warn">shown once</AdminBadge>
                  </div>
                  <input
                    readOnly
                    value={rotated.token}
                    aria-label="operator token"
                    data-testid="operator-token"
                  />
                  <div className="admin-form-actions">
                    <Button onClick={() => void copy(rotated.token)} testId="operator-token-copy">
                      <Icon name="check" size={13} />
                      copy token
                    </Button>
                  </div>
                  <p className="settings-hint">
                    store it on the operator host; the previous token stopped working
                  </p>
                </div>
              )}

              <AdminSection title="profile" icon="people" description="identity labels shown in the console and audit">
                <div className="admin-form-grid">
                  <AdminField label="display name" htmlFor="operator-name">
                    <input
                      id="operator-name"
                      value={draft.displayName}
                      disabled={locked || busy}
                      onChange={(event) => setDraft({ ...draft, displayName: event.target.value })}
                      data-testid="operator-name"
                    />
                  </AdminField>
                  <AdminField label="home bridge" htmlFor="operator-bridge" hint="label only; never called">
                    <input
                      id="operator-bridge"
                      value={draft.homeBridge}
                      disabled={locked || busy}
                      onChange={(event) => setDraft({ ...draft, homeBridge: event.target.value })}
                      placeholder="https://aviary.example.com"
                      data-testid="operator-bridge"
                    />
                  </AdminField>
                  <AdminField label="home agent" htmlFor="operator-agent" hint="agent id on that bridge">
                    <input
                      id="operator-agent"
                      value={draft.homeAgent}
                      disabled={locked || busy}
                      onChange={(event) => setDraft({ ...draft, homeAgent: event.target.value })}
                      placeholder="fennel"
                      data-testid="operator-agent"
                    />
                  </AdminField>
                  <AdminField
                    label="renew for days"
                    htmlFor="operator-renew"
                    hint={`current expiry ${when(selected.expiresAt)}`}
                  >
                    <input
                      id="operator-renew"
                      type="number"
                      min={1}
                      max={maxExpiry}
                      value={draft.renewDays}
                      disabled={locked || busy}
                      onChange={(event) => setDraft({ ...draft, renewDays: event.target.value })}
                      placeholder="unchanged"
                      data-testid="operator-renew"
                    />
                  </AdminField>
                </div>
                <div className="admin-form-actions">
                  <Button
                    variant="primary"
                    onClick={() => void save()}
                    disabled={busy || locked || !draftDirty}
                    testId="operator-save"
                  >
                    save changes
                  </Button>
                  {locked && selected.status === "revoked" && (
                    <span className="settings-hint">revoked operators cannot be edited</span>
                  )}
                </div>
              </AdminSection>

              <AdminSection
                title="scopes"
                icon="key"
                description="narrow capabilities delegated by this bridge"
              >
                <div className="operator-scope-list" role="group" aria-label="operator scopes">
                  {SCOPE_ORDER.map((scope) => (
                    <label className="admin-check operator-scope" key={scope}>
                      <input
                        type="checkbox"
                        checked={draft.scopes.includes(scope)}
                        disabled={locked || busy}
                        onChange={() => toggleScope(scope, draft.scopes, (next) => setDraft({ ...draft, scopes: next }))}
                        data-testid={`operator-scope-${scope}`}
                      />
                      <span className="operator-scope-text">
                        <span className="operator-scope-name">{scope}</span>
                        <span className="operator-scope-detail">{DEFAULT_SCOPE_DETAIL[scope]}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </AdminSection>

              <AdminSection title="credential" icon="lock" description="bearer token lifecycle">
                <div className="operator-facts" data-testid="operator-facts">
                  <span>
                    <span className="operator-fact-label">created</span> {when(selected.createdAt)} by{" "}
                    {selected.createdBy}
                  </span>
                  <span>
                    <span className="operator-fact-label">claimed</span>{" "}
                    {selected.claimedAt ? when(selected.claimedAt) : "not yet"}
                  </span>
                  <span>
                    <span className="operator-fact-label">expires</span> {when(selected.expiresAt)}
                  </span>
                  <span>
                    <span className="operator-fact-label">last used</span> {when(selected.lastUsedAt)}
                  </span>
                  {selected.status === "revoked" && (
                    <span>
                      <span className="operator-fact-label">revoked</span> {when(selected.revokedAt)}
                    </span>
                  )}
                </div>
                {selected.status !== "revoked" && (
                  <div className="admin-form-actions">
                    {selected.status === "invited" ? (
                      <p className="settings-hint">
                        waiting for the operator to claim this invitation
                        {selected.claimExpiresAt ? ` (link expires ${when(selected.claimExpiresAt)})` : ""}
                      </p>
                    ) : confirmRotate ? (
                      <span className="note-delete-actions" role="group" aria-label="rotate operator token">
                        <span className="note-delete-word">Rotate this token?</span>
                        <Button
                          variant="quiet"
                          className="note-delete-cancel"
                          onClick={() => setConfirmRotate(false)}
                          disabled={busy}
                          testId="operator-rotate-cancel"
                        >
                          cancel
                        </Button>
                        <Button
                          className="note-delete-confirm"
                          onClick={() => void rotate()}
                          disabled={busy}
                          testId="operator-rotate-confirm"
                        >
                          {busy ? "rotating…" : "rotate"}
                        </Button>
                      </span>
                    ) : (
                      <>
                        <Button onClick={() => setConfirmRotate(true)} disabled={busy} testId="operator-rotate">
                          <Icon name="key" size={13} />
                          rotate token
                        </Button>
                        <span className="settings-hint">invalidates the current token immediately</span>
                      </>
                    )}
                  </div>
                )}
              </AdminSection>

              <AdminSection
                title="revocation"
                icon="alert"
                description="stop this credential immediately"
              >
                {selected.status === "revoked" ? (
                  <p className="settings-hint" data-testid="operator-revoked-note">
                    revoked {when(selected.revokedAt)} — the next request fails; the record stays for audit
                  </p>
                ) : (
                  <div className="admin-danger-row">
                    {confirmRevoke ? (
                      <span className="note-delete-actions" role="group" aria-label="revoke operator">
                        <span className="note-delete-word">Revoke this operator?</span>
                        <Button
                          variant="quiet"
                          className="note-delete-cancel"
                          onClick={() => setConfirmRevoke(false)}
                          disabled={busy}
                          testId="operator-revoke-cancel"
                        >
                          cancel
                        </Button>
                        <Button
                          className="note-delete-confirm"
                          onClick={() => void revoke()}
                          disabled={busy}
                          testId="operator-revoke-confirm"
                        >
                          {busy ? "revoking…" : "revoke"}
                        </Button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="content-home-close"
                        onClick={() => setConfirmRevoke(true)}
                        disabled={busy}
                        data-testid="operator-revoke"
                      >
                        <Icon name="trash" size={11} />
                        revoke operator
                      </button>
                    )}
                    <p className="settings-hint">revocation takes effect on the next request</p>
                  </div>
                )}
              </AdminSection>
            </div>
          ) : (
            <div className="admin-detail">
              <EmptyState title="Select an operator" description="select an operator to edit" />
            </div>
          )}
        </AdminSplit>
      )}

      {createOpen && (
        <AdminDialog title="invite external operator" onClose={closeCreate} testId="new-operator-dialog">
          <form className="admin-dialog-form" onSubmit={add} aria-label="invite an external operator">
            <AdminField label="display name" htmlFor="new-operator-name">
              <input
                id="new-operator-name"
                value={newName}
                autoFocus
                onChange={(event) => setNewName(event.target.value)}
                placeholder="Fennel (lab)"
                data-testid="new-operator-name"
              />
            </AdminField>
            <div className="admin-form-grid">
              <AdminField label="home bridge" htmlFor="new-operator-bridge" hint="label only; never called">
                <input
                  id="new-operator-bridge"
                  value={newBridge}
                  onChange={(event) => setNewBridge(event.target.value)}
                  placeholder="https://aviary.example.com"
                  data-testid="new-operator-bridge"
                />
              </AdminField>
              <AdminField label="home agent" htmlFor="new-operator-agent" hint="agent id on that bridge">
                <input
                  id="new-operator-agent"
                  value={newAgent}
                  onChange={(event) => setNewAgent(event.target.value)}
                  placeholder="fennel"
                  data-testid="new-operator-agent"
                />
              </AdminField>
            </div>
            <AdminField
              label="scopes"
              htmlFor="new-operator-scopes"
              hint="least privilege; no admin role, no sessions"
              wide
            >
              <div
                id="new-operator-scopes"
                className="operator-scope-list"
                role="group"
                aria-label="new operator scopes"
                data-testid="new-operator-scopes"
              >
                {SCOPE_ORDER.map((scope) => (
                  <label className="admin-check operator-scope" key={scope}>
                    <input
                      type="checkbox"
                      checked={newScopes.includes(scope)}
                      onChange={() => toggleScope(scope, newScopes, setNewScopes)}
                      data-testid={`new-operator-scope-${scope}`}
                    />
                    <span className="operator-scope-text">
                      <span className="operator-scope-name">{scope}</span>
                      <span className="operator-scope-detail">{DEFAULT_SCOPE_DETAIL[scope]}</span>
                    </span>
                  </label>
                ))}
              </div>
            </AdminField>
            <AdminField
              label="expires in days"
              htmlFor="new-operator-expiry"
              hint={`1–${maxExpiry} days; default ${defaultExpiry}`}
            >
              <input
                id="new-operator-expiry"
                type="number"
                min={1}
                max={maxExpiry}
                value={newExpiry}
                onChange={(event) => setNewExpiry(event.target.value)}
                data-testid="new-operator-expiry"
              />
            </AdminField>
            {createError && <InlineNotice tone="danger">{createError}</InlineNotice>}
            <div className="admin-dialog-actions">
              <Button variant="quiet" onClick={closeCreate} disabled={busy}>
                cancel
              </Button>
              <Button type="submit" variant="primary" disabled={busy} testId="new-operator-add">
                create invite
              </Button>
            </div>
          </form>
        </AdminDialog>
      )}
    </div>
  );

  return page;
}
