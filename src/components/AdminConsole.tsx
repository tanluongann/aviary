// The standalone administration console shell: a quiet side navigation and one section at a time.
// It is its own browser page (/admin), not embedded in the conversation client; the shell carries
// the brand, section links, the signed-in administrator and the way back to Aviary.

import { useState } from "react";
import { deleteKey, readKey, writeKey } from "../lib/localStore";
import { ADMIN_SECTIONS, type AdminSection } from "../lib/route";
import type { Me } from "../types";
import { Avatar } from "../ui/Avatar";
import { Icon } from "../ui/Icon";
import { IconButton } from "../ui/primitives";
import { Logo } from "../ui/Logo";
import { AdminAgents } from "./AdminAgents";
import { AdminMatrix } from "./AdminMatrix";
import { AdminOperators } from "./AdminOperators";
import { AdminOverview } from "./AdminOverview";
import { PeoplePage } from "./PeoplePage";

interface SectionMeta {
  label: string;
  icon: Parameters<typeof Icon>[0]["name"];
}

const SECTIONS: Record<AdminSection, SectionMeta> = {
  overview: { label: "overview", icon: "chart" },
  agents: { label: "agents", icon: "robot" },
  users: { label: "users", icon: "person" },
  operators: { label: "operators", icon: "external" },
  access: { label: "access & interests", icon: "key" },
};

const sideCollapsedKey = (userId: string) => `aviary.user.${userId}.adminSideCollapsed`;

export function AdminConsole({
  me,
  section,
  onSection,
  onBack,
  scheme,
  onToggleScheme,
}: {
  me: Me;
  section: AdminSection;
  onSection: (section: AdminSection) => void;
  onBack: () => void;
  scheme: "dark" | "light";
  onToggleScheme: () => void;
}) {
  const user = me.user;
  const storageKey = sideCollapsedKey(user.id);
  const [sideCollapsed, setSideCollapsed] = useState(() => readKey(storageKey) === "1");
  const toggleSide = () =>
    setSideCollapsed((current) => {
      const next = !current;
      if (next) writeKey(storageKey, "1");
      else deleteKey(storageKey);
      return next;
    });
  return (
    <div className={`admin-shell${sideCollapsed ? " is-side-collapsed" : ""}`} data-testid="admin-console">
      <aside className="admin-side">
        <div className="admin-brand">
          <Logo subtitle="administration" />
          <IconButton
            icon="sidebar"
            label={sideCollapsed ? "expand sidebar" : "collapse sidebar"}
            expanded={!sideCollapsed}
            title={sideCollapsed ? "Expand sidebar" : "Collapse sidebar"}
            iconSize={16}
            onClick={toggleSide}
            testId={sideCollapsed ? "admin-side-expand" : "admin-side-collapse"}
            className="admin-side-toggle"
          />
        </div>

        <nav className="admin-nav" aria-label="administration sections">
          <ul className="admin-nav-list">
            {ADMIN_SECTIONS.map((id) => {
              const meta = SECTIONS[id];
              const on = id === section;
              return (
                <li key={id}>
                  <button
                    type="button"
                    className={`admin-nav-item${on ? " is-on" : ""}`}
                    aria-current={on ? "page" : undefined}
                    aria-label={meta.label}
                    title={sideCollapsed ? meta.label : undefined}
                    onClick={() => onSection(id)}
                    data-testid={`admin-nav-${id}`}
                  >
                    <Icon name={meta.icon} size={16} />
                    <span>{meta.label}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="admin-side-foot">
          <button
            type="button"
            className="admin-back"
            onClick={onBack}
            aria-label="open Aviary"
            title={sideCollapsed ? "Open Aviary" : undefined}
            data-testid="admin-back"
          >
            <Icon name="external" size={14} />
            <span>open Aviary</span>
          </button>
          <div className="admin-user">
            <Avatar name={user.name} seed={user.id} image={user.avatar} />
            <span className="admin-user-text">
              <span className="admin-user-name">{user.name}</span>
              <span className="admin-user-role">{user.role} · administration</span>
            </span>
            <IconButton
              icon={scheme === "light" ? "moon" : "sun"}
              label={scheme === "light" ? "switch to dark" : "switch to light"}
              iconSize={15}
              onClick={onToggleScheme}
              testId="admin-scheme-toggle"
              className="scheme-toggle"
            />
          </div>
        </div>
      </aside>

      <main className="admin-main">
        <div
          className={`admin-content${section === "agents" || section === "users" || section === "operators" ? " is-fill" : ""}`}
          data-testid={`admin-section-${section}`}
        >
          {section === "overview" ? (
            <AdminOverview onSection={onSection} />
          ) : section === "agents" ? (
            <AdminAgents onOpenAccess={() => onSection("access")} />
          ) : section === "users" ? (
            <PeoplePage embedded onClose={onBack} onOpenAccess={() => onSection("access")} />
          ) : section === "operators" ? (
            <AdminOperators />
          ) : (
            <AdminMatrix />
          )}
        </div>
      </main>
    </div>
  );
}
