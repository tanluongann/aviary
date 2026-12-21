// The shared dossier grammar of the agent page and the user page: back header, hero block, one fact
// section, and the sessions header with its search. The pages differ in content, not in structure —
// these components keep that structure in one place.
import type { ReactNode } from "react";
import { IconButton } from "../ui/primitives";
import { SectionHeader } from "../ui/SectionHeader";
import { SearchField } from "../ui/SearchField";
import type { IconName } from "../ui/Icon";

export function DossierHeader({
  title,
  subtitle,
  avatar,
  onBack,
}: {
  title: string;
  subtitle?: ReactNode;
  avatar: ReactNode;
  onBack: () => void;
}) {
  return (
    <header className="agent-head">
      <IconButton
        icon="chevron"
        label="back"
        size={32}
        iconSize={16}
        iconClassName="agent-back-icon"
        onClick={onBack}
        className="agent-back"
      />
      <div className="agent-head-identity">
        <span className="avatar-wrap">{avatar}</span>
        <span className="identity-lines">
          <span className="row-title">{title}</span>
          {subtitle}
        </span>
      </div>
    </header>
  );
}

export function DossierHero({
  eyebrow,
  avatar,
  title,
  titleTestId,
  meta,
  summary,
  footer,
}: {
  eyebrow: string;
  avatar: ReactNode;
  title: ReactNode;
  titleTestId?: string;
  meta: ReactNode;
  summary: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className="agent-hero" aria-label={eyebrow}>
      <span className="avatar-wrap agent-hero-avatar">{avatar}</span>
      <div className="agent-hero-id">
        <p className="agent-hero-eyebrow">{eyebrow}</p>
        <div className="agent-hero-title" data-testid={titleTestId}>
          {title}
        </div>
        <p className="agent-hero-meta">{meta}</p>
        <p className="agent-summary">{summary}</p>
        {footer}
      </div>
    </section>
  );
}

export function DossierFact({
  icon,
  title,
  children,
}: {
  icon: IconName;
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="agent-fact">
      <SectionHeader icon={icon}>{title}</SectionHeader>
      {children}
    </div>
  );
}

export function DossierSessionsHead({
  query,
  onQuery,
  children,
}: {
  query: string;
  onQuery: (value: string) => void;
  children?: ReactNode;
}) {
  return (
    <div className="agent-sessions-head">
      <SectionHeader icon="thread">sessions</SectionHeader>
      <SearchField
        value={query}
        onChange={onQuery}
        placeholder="search sessions…"
        ariaLabel="search sessions"
        className="agent-search"
      />
      {children}
    </div>
  );
}
