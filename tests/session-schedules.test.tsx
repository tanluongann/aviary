// Scheduled work surfaced where the conversation lives: bound to the session, with next fire, last
// delivery, and an explicit warning when an active schedule has no next fire (active != can fire).

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SessionDetail } from "../src/components/SessionDetail";
import type { Agent, Schedule } from "../src/types";
import { agents, fixtureNow, fixtureSessions } from "./fixtures/canonical";

const NOW = fixtureNow;
const inHours = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const baseAgent = agents.find((agent) => agent.id === "coral")!;
const session = fixtureSessions["coral/aerie-main"][0];

const withSchedules = (schedules: Schedule[]): Agent => ({
  ...baseAgent,
  runtimes: [{ ...baseAgent.runtimes[0], schedules }],
});

const renderDetail = (agent: Agent) =>
  render(
    <SessionDetail
      session={session}
      agent={agent}
      runtime={agent.runtimes[0]}
      now={NOW}
      onDecide={vi.fn()}
      onSend={vi.fn()}
    />,
  );

describe("SessionDetail — schedules in the conversation", () => {
  it("shows next fire, last delivery and the no-next-fire warning for bound schedules only", () => {
    renderDetail(
      withSchedules([
        {
          id: "brief",
          title: "Daily brief",
          cadence: "daily 17:00 · Asia/Shanghai",
          nextAt: inHours(3),
          lastAt: hoursAgo(2),
          enabled: true,
          sessionId: session.id,
        },
        {
          id: "unarmed",
          title: "Never armed",
          cadence: "cron 0 4 * * *",
          enabled: true,
          sessionId: session.id,
        },
        {
          id: "off",
          title: "Paused digest",
          cadence: "daily 08:30",
          enabled: false,
          sessionId: session.id,
        },
        {
          id: "other",
          title: "Other conversation",
          nextAt: inHours(1),
          enabled: true,
          sessionId: "some-other-session",
        },
      ]),
    );
    const strip = screen.getByTestId("session-schedules");
    expect(strip).toHaveTextContent("Daily brief");
    expect(strip).toHaveTextContent("next in 3h");
    expect(strip).toHaveTextContent("daily 17:00 · Asia/Shanghai");
    expect(strip).toHaveTextContent("last 2h ago");
    // active with no armed occurrence is called out, not silently shown as running
    const unarmed = screen.getByTestId("session-schedule-unarmed");
    expect(unarmed).toHaveTextContent("no next fire");
    expect(unarmed).toHaveTextContent("no delivery yet");
    const off = screen.getByTestId("session-schedule-off");
    expect(off).toHaveTextContent("off");
    expect(strip).not.toHaveTextContent("Other conversation");
  });

  it("stays out of the way when the conversation has no bound schedules", () => {
    renderDetail(
      withSchedules([
        { id: "other", title: "Other conversation", nextAt: inHours(1), enabled: true, sessionId: "elsewhere" },
      ]),
    );
    expect(screen.queryByTestId("session-schedules")).toBeNull();
  });
});
