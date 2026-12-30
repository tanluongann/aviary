// The scheduled work bound to this conversation, shown where the conversation lives: next fire
// (or the explicit "no next fire" warning when a schedule is active but not armed) and the last
// delivery. The same facts the agent page shows, scoped to the session they deliver into.

import type { Schedule } from "../types";
import { formatAge, formatNext } from "../lib/derive";
import { Icon } from "../ui/Icon";

export function SessionSchedules({ schedules, now }: { schedules: Schedule[]; now: Date }) {
  if (schedules.length === 0) return null;
  return (
    <section className="session-schedules" aria-label="scheduled in this conversation" data-testid="session-schedules">
      <div className="session-schedules-head">
        <Icon name="clock" size={13} />
        <span>scheduled in this conversation</span>
      </div>
      <ul className="session-schedules-list list-card">
        {schedules.map((schedule) => {
          const off = schedule.enabled === false;
          const next = formatNext(schedule.nextAt, now);
          const nextLabel = off ? "" : next === "due" ? "due" : next ? `next ${next}` : "";
          const lastLabel = schedule.lastAt ? `last ${formatAge(schedule.lastAt, now)}` : "no delivery yet";
          const meta = [nextLabel, schedule.cadence, lastLabel].filter(Boolean);
          return (
            <li key={schedule.id} className="session-schedule-row" data-testid={`session-schedule-${schedule.id}`}>
              <span className="session-schedule-title">{schedule.title}</span>
              <span className="session-schedule-meta">
                {off && <span className="chip chip-muted">off</span>}
                {!off && !nextLabel && <span className="chip chip-warn">no next fire</span>}
                {meta.map((part, index) => (
                  <span key={`${index}:${part}`}>{part}</span>
                ))}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
