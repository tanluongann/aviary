// How one agent-declared task reads on screen. The agent owns the estimate; this only decides what the
// bar shows now: a real percent when it gave one, otherwise a time-based fill from its ETA (capped so a
// passed estimate never claims completion). One task slipping says so without stopping its siblings.

import type { TaskProgress } from "../types";

export const hasLiveProgress = (tasks?: TaskProgress[]): boolean => Boolean(tasks?.some((task) => task.state !== "done"));

/** Still working, specifically: a failed task is finished, not in progress. */
export const hasActiveProgress = (tasks?: TaskProgress[]): boolean =>
  Boolean(tasks?.some((task) => task.state === "active"));

export type ProgressTone = "is-active" | "is-overdue" | "is-stale" | "is-failed";

export interface ProgressView {
  /** 0–100 for the bar; absent means indeterminate (no percent and no ETA) */
  percent?: number;
  note: string;
  tone: ProgressTone;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

function remaining(ms: number): string {
  const sec = Math.max(0, Math.ceil(ms / 1000));
  if (sec < 60) return `~${sec}s left`;
  if (sec < 3600) return `~${Math.ceil(sec / 60)}m left`;
  return `~${Math.ceil(sec / 3600)}h left`;
}

export function progressView(task: TaskProgress, now = new Date()): ProgressView {
  if (task.state === "failed") {
    return { percent: task.percent ?? 100, note: "failed", tone: "is-failed" };
  }
  const updated = Date.parse(task.updatedAt) || Date.now();
  const elapsed = Math.max(0, now.getTime() - updated);
  const etaMs = task.etaSeconds && task.etaSeconds > 0 ? task.etaSeconds * 1000 : undefined;
  // an agent that has gone quiet is not the same as a finished task; do not leave a bar looking live
  const staleAfter = Math.max(90_000, (etaMs ?? 90_000) * 2);
  const stale = elapsed > staleAfter;
  const overdue = etaMs !== undefined && elapsed > etaMs && (task.percent ?? 0) < 100;
  const percent =
    task.percent !== undefined
      ? clamp(Math.round(task.percent), 0, 100)
      : etaMs !== undefined
        ? clamp(Math.round((elapsed / etaMs) * 95), 0, 95)
        : undefined;
  if (stale) return { ...(percent !== undefined ? { percent } : {}), note: "no update", tone: "is-stale" };
  if (overdue) return { ...(percent !== undefined ? { percent } : {}), note: "taking longer than expected", tone: "is-overdue" };
  const parts: string[] = [];
  if (task.percent !== undefined) parts.push(`${Math.round(percent ?? 0)}%`);
  if (etaMs !== undefined) parts.push(remaining(etaMs - elapsed));
  return {
    ...(percent !== undefined ? { percent } : {}),
    note: parts.length ? parts.join(" · ") : "working",
    tone: "is-active",
  };
}
