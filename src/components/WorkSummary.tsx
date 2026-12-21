// The work rail at the bottom of the conversation: what the agent is running and what it has produced,
// condensed to pills that expand in place. It is chrome beside the composer, never a message bubble;
// the task rows use rings and the files are bullets, so a long task title or twenty files cannot push
// the transcript around. The content panel keeps the full documents.

import { useState } from "react";
import type { Artifact, TaskProgress } from "../types";
import { tabFromArtifact } from "../lib/content";
import { progressView, type ProgressTone } from "../lib/progress";
import { ContentIcon } from "./ContentIcon";
import { Icon } from "../ui/Icon";
import { ProgressRing } from "./ProgressRing";
import { ProgressStack } from "./ProgressStack";

export function WorkSummary({
  tasks,
  artifacts,
  onOpenArtifact,
  now,
}: {
  tasks?: TaskProgress[];
  artifacts?: Artifact[];
  /** absent means this surface has no content panel to open a file in */
  onOpenArtifact?: (artifact: Artifact) => void;
  now: Date;
}) {
  const [tasksOpen, setTasksOpen] = useState(false);
  const [filesOpen, setFilesOpen] = useState(false);

  const list = tasks ?? [];
  const activeTasks = list.filter((task) => task.state === "active");
  const failedTasks = list.filter((task) => task.state === "failed");
  const finishedTasks = list.filter((task) => task.state === "done");
  const views = activeTasks.map((task) => progressView(task, now));
  const defined = views.map((view) => view.percent).filter((percent): percent is number => percent !== undefined);
  const aggregate = defined.length ? Math.round(defined.reduce((sum, percent) => sum + percent, 0) / defined.length) : undefined;
  const tone: ProgressTone = views.some((view) => view.tone === "is-overdue")
    ? "is-overdue"
    : views.some((view) => view.tone === "is-stale")
      ? "is-stale"
      : "is-active";

  const openable = (artifacts ?? []).flatMap((artifact) => {
    const tab = tabFromArtifact(artifact);
    return tab ? [{ artifact, tab }] : [];
  });

  if (activeTasks.length === 0 && failedTasks.length === 0 && finishedTasks.length === 0 && openable.length === 0) {
    return null;
  }

  const toggleTasks = () => setTasksOpen((open) => !open);
  const caret = (open: boolean) => (
    <Icon name="chevron" size={11} className={`work-caret${open ? " is-open" : ""}`} />
  );

  return (
    <section className="work-summary" aria-label="work summary" data-testid="work-summary">
      {tasksOpen && (
        <div className="work-panel" id="work-tasks" data-testid="work-tasks">
          <ProgressStack tasks={list} all bare />
        </div>
      )}
      {filesOpen && (
        <ul className="work-panel work-files" id="work-files" aria-label="files from this session" data-testid="work-files">
          {openable.map(({ artifact, tab }) => {
            const title = artifact.title?.trim() || "artifact";
            return (
              <li key={artifact.id}>
                <button
                  type="button"
                  className="work-file"
                  onClick={() => onOpenArtifact?.(artifact)}
                  aria-label={`open ${title} in the content panel`}
                  data-testid={`artifact-link-${artifact.id}`}
                >
                  <span className="work-file-bullet" aria-hidden="true" />
                  <ContentIcon kind={tab.kind} size={14} />
                  <span className="work-file-title">{title}</span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <div className="work-pills" role="group" aria-label="work">
        {list.length > 0 && (
          <button
            type="button"
            className="work-pill"
            onClick={toggleTasks}
            aria-expanded={tasksOpen}
            aria-controls="work-tasks"
            aria-label={`work — ${activeTasks.length} in progress, ${finishedTasks.length} finished, ${failedTasks.length} failed`}
            data-testid="work-progress-toggle"
          >
            <span className="work-seg">
              {activeTasks.length > 0 && (
                <span className="work-pill-ring" aria-hidden="true">
                  <ProgressRing percent={aggregate} tone={tone} label="task progress" size={18} />
                </span>
              )}
              <span>In progress</span>
              <span className="work-pill-count">{activeTasks.length}</span>
            </span>
            {finishedTasks.length > 0 && (
              <>
                <span className="work-seg-dot" aria-hidden="true">·</span>
                <span className="work-seg is-done" data-testid="work-finished">
                  <Icon name="check" size={13} />
                  <span>Finished</span>
                  <span className="work-pill-count">{finishedTasks.length}</span>
                </span>
              </>
            )}
            {failedTasks.length > 0 && (
              <>
                <span className="work-seg-dot" aria-hidden="true">·</span>
                <span className="work-seg is-failed" data-testid="work-failed">
                  <Icon name="alert" size={13} />
                  <span>Failed</span>
                  <span className="work-pill-count">{failedTasks.length}</span>
                </span>
              </>
            )}
            {caret(tasksOpen)}
          </button>
        )}
        {openable.length > 0 && (
          <button
            type="button"
            className="work-pill"
            onClick={() => setFilesOpen((open) => !open)}
            aria-expanded={filesOpen}
            aria-controls="work-files"
            aria-label={`${openable.length} ${openable.length === 1 ? "file" : "files"} from this session`}
            data-testid="work-files-toggle"
          >
            <Icon name="file" size={14} />
            <span className="work-pill-word">Files</span>
            <span className="work-pill-count">{openable.length}</span>
            {caret(filesOpen)}
          </button>
        )}
      </div>
    </section>
  );
}
