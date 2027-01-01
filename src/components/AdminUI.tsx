// The shared furniture of the administration console. Users and Agents are the same job — find a
// record in a list, scan its state, edit it beside the list — so they are built from the same page
// header, split list/detail layout, list rows, detail header, sections and create dialog. One set of
// parts means learning one page teaches the other, and a future admin surface inherits the same
// rhythm. (The matrix keeps its bespoke table, but uses the same page header and badges.)

import { useEffect, type ReactNode } from "react";
import { Avatar } from "../ui/Avatar";
import { Icon, type IconName } from "../ui/Icon";
import { IconButton } from "../ui/primitives";
import { SearchField } from "../ui/SearchField";
import { SectionHeader } from "../ui/SectionHeader";

export interface AdminAvatarSpec {
  name: string;
  seed: string;
  hue?: number;
  initials?: string;
  image?: string;
  /** the identity type: agents carry the robot glyph, users the person glyph */
  kind?: "agent" | "human" | "operator";
  /** the client's presence dot: green when reachable, red when disconnected */
  presence?: "on" | "off";
  /** the identity holds the tenant admin role: marked on the avatar everywhere in the console */
  admin?: boolean;
}

function AdminAvatar({ avatar }: { avatar: AdminAvatarSpec }) {
  const glyph = avatar.kind === "agent" ? "robot" : avatar.kind === "human" ? "person" : avatar.kind === "operator" ? "external" : undefined;
  return (
    <span className="avatar-wrap">
      <Avatar
        name={avatar.name}
        seed={avatar.seed}
        hue={avatar.hue}
        initials={avatar.initials}
        image={avatar.image}
        glyph={glyph}
      />
      {avatar.admin && (
        <span className="admin-mark" role="img" aria-label="tenant admin" title="tenant admin">
          <Icon name="key" size={9} />
        </span>
      )}
      {avatar.presence && (
        <span className={`presence ${avatar.presence === "off" ? "dot-off" : "dot-on"}`} aria-hidden="true" />
      )}
    </span>
  );
}

export type AdminTone = "neutral" | "accent" | "warn" | "danger" | "muted" | "agent" | "human" | "admin";

export function AdminBadge({ children, tone = "neutral" }: { children: ReactNode; tone?: AdminTone }) {
  return <span className={`admin-badge is-${tone}`}>{children}</span>;
}

/** A section's title band. One h1 per page, one short line of framing, the page's single primary action. */
export function AdminPageHead({
  title,
  subtitle,
  actions,
  testId,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
  testId?: string;
}) {
  return (
    <header className="admin-page-head" data-testid={testId}>
      <div className="admin-page-heading">
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {actions && <div className="admin-page-actions">{actions}</div>}
    </header>
  );
}

export function AdminSplit({
  children,
  className = "",
  testId,
}: {
  children: ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <div className={`admin-split${className ? ` ${className}` : ""}`} data-testid={testId}>
      {children}
    </div>
  );
}

/** The left side of the master–detail pair: a quiet search, a count, and the rows. */
export function AdminListPanel({
  label,
  search,
  onSearch,
  placeholder,
  count,
  children,
  footer,
  searchTestId = "admin-search",
}: {
  label: string;
  search: string;
  onSearch: (value: string) => void;
  placeholder: string;
  count: number;
  children: ReactNode;
  footer?: ReactNode;
  searchTestId?: string;
}) {
  return (
    <aside className="admin-list-panel" aria-label={label}>
      <div className="admin-list-toolbar">
        <SearchField
          value={search}
          onChange={onSearch}
          placeholder={placeholder}
          ariaLabel={placeholder}
          testId={searchTestId}
          className="admin-search"
          iconSize={13}
        />
        <span className="admin-list-count" aria-label={`${count} total`}>{count}</span>
      </div>
      <div className="admin-list-body">{children}</div>
      {footer && <div className="admin-list-foot">{footer}</div>}
    </aside>
  );
}

export function AdminListRow({
  avatar,
  title,
  subtitle,
  badges,
  selected,
  onClick,
  testId,
  label,
}: {
  avatar: AdminAvatarSpec;
  title: string;
  subtitle?: string;
  badges?: ReactNode;
  selected?: boolean;
  onClick: () => void;
  testId?: string;
  label?: string;
}) {
  return (
    <button
      type="button"
      className={`admin-list-row${selected ? " is-on" : ""}`}
      onClick={onClick}
      aria-current={selected ? "true" : undefined}
      aria-label={label}
      data-testid={testId}
    >
      <AdminAvatar avatar={avatar} />
      <span className="admin-list-row-text">
        <span className="admin-list-row-title">{title}</span>
        {subtitle && <span className="admin-list-row-sub">{subtitle}</span>}
      </span>
      {badges && <span className="admin-list-row-badges">{badges}</span>}
    </button>
  );
}

/** The detail pane's identity band: portrait, name, id/state line, and quick status. */
export function AdminDetailHeader({
  avatar,
  title,
  meta,
  badges,
  actions,
}: {
  avatar: AdminAvatarSpec;
  title: string;
  meta?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="admin-detail-head">
      <AdminAvatar avatar={avatar} />
      <div className="admin-detail-heading">
        <div className="admin-detail-name">{title}</div>
        {meta && <div className="admin-detail-meta">{meta}</div>}
        {badges && <div className="admin-detail-badges">{badges}</div>}
      </div>
      {actions && <div className="admin-detail-actions">{actions}</div>}
    </header>
  );
}

export function AdminSection({
  title,
  icon,
  description,
  actions,
  children,
  testId,
  className = "",
}: {
  title: string;
  icon: IconName;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <section className={`admin-card${className ? ` ${className}` : ""}`} aria-label={title} data-testid={testId}>
      <div className="admin-card-head">
        <div>
          <SectionHeader as="h2" icon={icon}>{title}</SectionHeader>
          {description && <p>{description}</p>}
        </div>
        {actions && <div className="admin-card-actions">{actions}</div>}
      </div>
      {children}
    </section>
  );
}

/** One focused create/edit form: the list stays visible behind it, so comparing against it is one glance. */
export function AdminDialog({
  title,
  onClose,
  children,
  testId,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
}) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="admin-dialog-layer"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="admin-dialog" role="dialog" aria-modal="true" aria-label={title} data-testid={testId}>
        <header className="admin-dialog-head">
          <h2>{title}</h2>
          <IconButton icon="close" label="close" size={28} iconSize={15} onClick={onClose} className="admin-dialog-close" />
        </header>
        {children}
      </div>
    </div>
  );
}

/** Shared field wrapper so both dialogs and detail forms use the same label/input rhythm. */
export function AdminField({
  label,
  htmlFor,
  hint,
  wide = false,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <div className={`admin-field${wide ? " is-wide" : ""}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <span className="admin-field-hint">{hint}</span>}
    </div>
  );
}

/** Deterministic short id from a display name; the server validates the same slug shape. */
export function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}
