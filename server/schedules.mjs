// An agent's scheduled work as its harness plugin reports it — crons, daily briefs, dream passes,
// reminders (`GET /schedules`). The plugin owns the reading; the bridge validates the answer and the
// client only renders it. Types for this module live in schedules.d.mts so tests can import it.

const MAX_ID = 200;
const MAX_TITLE = 200;
const MAX_TEXT = 120;
const MAX_TOKEN = 80;

const clean = (value, max) => {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  return text ? text.slice(0, max) : undefined;
};

const isoTime = (value) => {
  if (typeof value !== "string" || !value.trim()) return undefined;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : undefined;
};

/**
 * Read a plugin's `{schedules}` answer (or a bare list). Rows without an id or a title are dropped,
 * unknown fields are ignored, and an absent optional field stays absent rather than invented.
 * Sorted by next occurrence, then title and id, so two harnesses produce one order.
 */
export function normaliseSchedules(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.schedules) ? input.schedules : [];
  const out = [];
  const seen = new Set();
  for (const item of list) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const id = clean(item.id, MAX_ID);
    const title = clean(item.title, MAX_TITLE);
    if (!id || !title || seen.has(id)) continue;
    seen.add(id);
    const schedule = { id, title };
    const kind = clean(item.kind, MAX_TOKEN);
    if (kind) schedule.kind = kind;
    const cadence = clean(item.cadence, MAX_TEXT);
    if (cadence) schedule.cadence = cadence;
    const nextAt = isoTime(item.nextAt);
    if (nextAt) schedule.nextAt = nextAt;
    const lastAt = isoTime(item.lastAt);
    if (lastAt) schedule.lastAt = lastAt;
    if (typeof item.enabled === "boolean") schedule.enabled = item.enabled;
    const sessionId = clean(item.sessionId, MAX_ID);
    if (sessionId) schedule.sessionId = sessionId;
    const target = clean(item.target, MAX_ID);
    if (target) schedule.target = target;
    out.push(schedule);
  }
  return out.sort(
    (a, b) =>
      String(a.nextAt ?? "9999").localeCompare(String(b.nextAt ?? "9999")) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}
