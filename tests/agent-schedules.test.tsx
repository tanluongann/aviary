// The agent page's schedules fact: recurring and one-shot work the harness reports, read-only, with a
// session-bound row opening that session.

import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AgentPage } from "../src/components/AgentPage";
import type { Agent, Schedule } from "../src/types";
import { agents, fixtureNow, fixtureSessions } from "./fixtures/canonical";

const NOW = fixtureNow;
const inHours = (hours: number) => new Date(NOW.getTime() + hours * 3_600_000).toISOString();
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000).toISOString();

const base = agents.find((agent) => agent.id === "coral")!;
const runtime = base.runtimes[0];
const withSchedules = (schedules?: Schedule[]): Agent => ({
  ...base,
  runtimes: [{ ...runtime, ...(schedules === undefined ? {} : { schedules }) }],
});

const page = (agent: Agent, onOpenSession = vi.fn()) =>
  render(
    <AgentPage
      agent={agent}
      agents={agents}
      sessions={fixtureSessions}
      now={NOW}
      onOpenSession={onOpenSession}
      onBack={vi.fn()}
    />,
  );

describe("AgentPage — the schedules fact", () => {
  it("lists the harness's scheduled work and opens a session-bound row", async () => {
    const onOpenSession = vi.fn();
    page(
      withSchedules([
        {
          id: "dream",
          title: "dreaming",
          kind: "dreaming.daily",
          cadence: "daily 04:00 · Asia/Shanghai",
          nextAt: inHours(3),
          lastAt: hoursAgo(2),
          enabled: true,
          sessionId: "sess-main",
        },
        {
          id: "digest",
          title: "digest to peer-a",
          kind: "a2a.digest",
          cadence: "daily 08:30 · Asia/Shanghai",
          enabled: false,
          target: "peer-a",
        },
        { id: "overdue", title: "Overdue check", nextAt: hoursAgo(1) },
      ]),
      onOpenSession,
    );
    const list = screen.getByTestId("agent-schedules");
    expect(list).toHaveTextContent("dreaming");
    expect(list).toHaveTextContent("next in 3h");
    expect(list).toHaveTextContent("daily 04:00 · Asia/Shanghai");
    expect(list).toHaveTextContent("last 2h ago");
    expect(list).toHaveTextContent("digest to peer-a");
    expect(list).toHaveTextContent("off");
    expect(list).toHaveTextContent("due");

    // a schedule bound to a session is a button that opens it
    await userEvent.click(screen.getByTestId("agent-schedule-dream"));
    expect(onOpenSession).toHaveBeenCalledWith("aerie-main", "sess-main");
    // a schedule with no session is read-only, not a dead button
    expect(within(list).queryByRole("button", { name: /digest to peer-a/ })).toBeNull();
  });

  it("says none scheduled when the harness reports an empty list", () => {
    page(withSchedules([]));
    expect(screen.queryByTestId("agent-schedules")).toBeNull();
    expect(screen.getByTestId("agent-page")).toHaveTextContent("none scheduled");
  });

  it("omits the fact when the harness does not report schedules", () => {
    page(withSchedules(undefined));
    expect(screen.queryByTestId("agent-schedules")).toBeNull();
    expect(screen.getByTestId("agent-page")).not.toHaveTextContent("none scheduled");
  });
});
