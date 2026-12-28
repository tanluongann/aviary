// What a harness plugin may say is scheduled for an agent: the bridge keeps the shape honest and
// drops junk, without inventing absent fields.

import { describe, expect, it } from "vitest";
import { normaliseSchedules } from "../server/schedules.mjs";

describe("what a plugin may say is scheduled", () => {
  it("keeps the fields a schedule carries and normalises its times", () => {
    expect(
      normaliseSchedules({
        schedules: [
          {
            id: "sched-1",
            title: "Daily brief",
            kind: "daily",
            cadence: "daily 17:00 · Asia/Shanghai",
            nextAt: "2026-12-28T09:00:00.000+00:00",
            lastAt: "2026-12-27T09:00:00.012Z",
            enabled: true,
            sessionId: "aviary-1",
            target: "peer-a",
            prompt: "not for the window",
          },
        ],
      }),
    ).toEqual([
      {
        id: "sched-1",
        title: "Daily brief",
        kind: "daily",
        cadence: "daily 17:00 · Asia/Shanghai",
        nextAt: "2026-12-28T09:00:00.000Z",
        lastAt: "2026-12-27T09:00:00.012Z",
        enabled: true,
        sessionId: "aviary-1",
        target: "peer-a",
      },
    ]);
  });

  it("drops rows without an id or title, duplicates and junk dates", () => {
    expect(
      normaliseSchedules({
        schedules: [
          null,
          "nope",
          { id: "", title: "No id" },
          { id: "no-title", title: "   " },
          { id: "ok", title: "Keep me", nextAt: "not-a-date", lastAt: 42, enabled: "yes" },
          { id: "ok", title: "Duplicate id" },
        ],
      }),
    ).toEqual([{ id: "ok", title: "Keep me" }]);
  });

  it("sorts by next occurrence, then title, and keeps an empty answer", () => {
    expect(
      normaliseSchedules({
        schedules: [
          { id: "later", title: "Later", nextAt: "2026-12-29T09:00:00Z" },
          { id: "b", title: "B", nextAt: "2026-12-28T09:00:00Z" },
          { id: "a", title: "A", nextAt: "2026-12-28T09:00:00Z" },
          { id: "off", title: "Off", enabled: false },
        ],
      }).map((row) => row.id),
    ).toEqual(["a", "b", "later", "off"]);
    expect(normaliseSchedules({ schedules: [] })).toEqual([]);
    expect(normaliseSchedules()).toEqual([]);
    expect(normaliseSchedules([{ id: "bare", title: "Bare list" }])).toEqual([{ id: "bare", title: "Bare list" }]);
  });
});
