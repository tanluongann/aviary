// Shared page feedback: one inline notice for results/errors, one card empty state, one loading line.
// Pages use these instead of styling their own <p className="people-error"> or empty paragraphs.
import type { ReactNode } from "react";

export function InlineNotice({
  tone = "info",
  role,
  children,
  testId,
  className = "",
}: {
  tone?: "info" | "success" | "warn" | "danger";
  role?: "status" | "alert";
  children: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <p
      role={role ?? (tone === "danger" || tone === "warn" ? "alert" : "status")}
      className={`inline-notice is-${tone}${className ? ` ${className}` : ""}`}
      data-testid={testId}
    >
      {children}
    </p>
  );
}

export function EmptyState({
  title,
  description,
  action,
  testId,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  testId?: string;
}) {
  return (
    <div className="empty-state" data-testid={testId}>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {action && <div className="empty-state-action">{action}</div>}
    </div>
  );
}

export function LoadingState({ children = "loading…", testId }: { children?: ReactNode; testId?: string }) {
  return (
    <p className="loading-state" role="status" data-testid={testId}>
      {children}
    </p>
  );
}
