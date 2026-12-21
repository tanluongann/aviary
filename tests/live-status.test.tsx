// One status for every surface: the rail row, the agent row and the chat header read the same live
// session. The rail is a list projection; when the open session's detail is fresher, its status, tail
// and progress are what the row must show — otherwise the selected row says idle while the header
// beside it says thinking (measured 2026-12-14).

import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { App } from "../src/App";
import { agents, fixtureNow, fixtureSessions } from "./fixtures/canonical";
import type { Connector, Session } from "../src/types";

const NOW = fixtureNow;
const RUNTIME = "dsh-agent-host:9207";
const base = fixtureSessions[`fennel/${RUNTIME}`][0];

const listed: Session = {
  ...base,
  status: "idle",
  items: [],
  updatedAt: new Date(NOW.getTime() - 60_000).toISOString(),
  asOf: new Date(NOW.getTime() - 60_000).toISOString(),
};
const live: Session = {
  ...base,
  status: "running",
  items: [{ id: "u-live", role: "user", text: "are you there?", at: new Date(NOW.getTime() - 1000).toISOString() }],
  updatedAt: new Date(NOW.getTime() - 1000).toISOString(),
  asOf: new Date(NOW.getTime()).toISOString(),
};

const connector: Connector = {
  listAgents: async () => agents.filter((agent) => agent.id === "fennel"),
  listSessions: async () => [listed],
  getSession: async () => live,
};

describe("the selected session has one status everywhere", () => {
  it("shows the live detail's thinking on the row and the agent, not the stale projection's idle", async () => {
    render(<App connector={connector} now={NOW} timing={{ pollMs: 50, settleMs: 90, clockTickMs: 50 }} />);
    await screen.findByRole("navigation", { name: "agents" });

    await waitFor(() => expect(screen.getByTestId("session-status")).toHaveTextContent("thinking"));
    await waitFor(() => expect(screen.getByTestId(`session-${base.id}`)).toHaveTextContent("thinking"));
    expect(screen.getByTestId("agent-status-fennel")).toHaveTextContent("thinking");
    // and the row is not still showing the projection's word
    expect(screen.getByTestId(`session-${base.id}`)).not.toHaveTextContent("idle");
  });
});
