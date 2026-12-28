// The tasks a session is running, above the composer. One session can have several jobs at once, so
// this is a stack keyed by the agent's task id, never a single session-wide bar. The condensed pill
// shows the ring; this is the expanded row list. It ticks locally so an ETA counts down and an overdue
// estimate says so; the words stay the agent's. `all` also shows finished tasks for the work panel.

import { useEffect, useState } from "react";
import type { TaskProgress } from "../types";
import { progressView } from "../lib/progress";
import { Icon } from "../ui/Icon";
import { ProgressRing } from "./ProgressRing";

const VISIBLE = 3;

export function ProgressStack({ tasks, bare = false, all = false, card = false }: { tasks?: TaskProgress[]; bare?: boolean; all?: boolean; /** the rows sit in a bordered list card (the content home) */ card?: boolean }) {
  const [now, setNow] = useState(() => new Date());
  const [expanded, setExpanded] = useState(false);
  const list = tasks ?? [];
  // done tasks disappear from the live stack; the chat's work panel can show them behind `all`
  const live = list.filter((task) => task.state !== "done");
  // Open work first, then failures, then finished: the first three rows must answer "what is running?"
  // before a finished row can push a live one behind `show more`.
  const rank = { active: 0, failed: 1, done: 2 } as const;
  const candidates = [...(all ? list : live)].sort((a, b) => rank[a.state] - rank[b.state]);
  // only tick while there is something to count down
  useEffect(() => {
    if (live.length === 0) return;
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, [live.length]);
  if (candidates.length === 0) return null;
  const shown = expanded ? candidates : candidates.slice(0, VISIBLE);
  const hidden = candidates.length - shown.length;
  return (
    <div className={`progress-stack${bare ? " is-bare" : ""}`} data-testid="progress-stack" aria-label="task progress">
      <ul className={card ? "list-card" : undefined}>
        {shown.map((task) => {
          const done = task.state === "done";
          const view = progressView(task, now);
          const tone = done ? "is-done" : view.tone;
          const note = done ? "finished" : view.note;
          return (
            <li className={`progress-task ${tone}`} key={task.id} data-testid={`progress-${task.id}`}>
              <ProgressRing percent={view.percent} tone={tone} label={task.label} note={note} done={done} size={18} />
              <span className="progress-label">{task.label}</span>
              <span className="progress-note">{note}</span>
            </li>
          );
        })}
      </ul>
      {hidden > 0 && (
        <button type="button" className="progress-more" onClick={() => setExpanded(true)}>
          {hidden} more
          <Icon name="chevron" size={11} />
        </button>
      )}
      {expanded && candidates.length > VISIBLE && (
        <button type="button" className="progress-more" onClick={() => setExpanded(false)}>
          show less
        </button>
      )}
    </div>
  );
}
