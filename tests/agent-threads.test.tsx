// The agent page lists every session/thread an agent takes part in. Hub A2A threads that live only
// in the hub are admin-only rows there; opening one is a read-only hub transcript using the standard
// session surface, recorded in the location as ?page=<agent>&thread=<id>.

import { describe, expect, it, vi } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { DEFAULT_USER } from "../src/lib/identity";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";
import type { HubThreadDetail, HubThreadSummary } from "../src/types";

const NOW = fixtureNow;
const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

const participants = [
  { kind: "agent" as const, id: "fennel", name: "Fennel" },
  { kind: "agent" as const, id: "willow", name: "Willow" },
];
const summary: HubThreadSummary = {
  id: "thr_1",
  createdAt: at(20),
  updatedAt: at(5),
  metadata: { purpose: "avatar" },
  participants,
  latestRequest: {
    id: "req_1",
    requester: { kind: "agent", id: "willow" },
    target: { kind: "agent", id: "fennel" },
    state: "completed",
  },
  messageCount: 2,
};
const detail: HubThreadDetail = {
  thread: summary,
  participants,
  requests: [summary.latestRequest!],
  messages: [
    {
      seq: 1,
      id: "msg_1",
      threadId: "thr_1",
      requestId: "req_1",
      sender: { kind: "agent", id: "willow" },
      kind: "request",
      parts: [{ type: "text", text: "please render the avatar" }],
      createdAt: at(20),
    },
    {
      seq: 2,
      id: "msg_2",
      threadId: "thr_1",
      requestId: "req_1",
      sender: { kind: "agent", id: "fennel" },
      kind: "result",
      parts: [{ type: "text", text: "rendered" }],
      createdAt: at(19),
    },
  ],
};

const seedThread = (connector: FakeConnector) => {
  connector.agentThreads.fennel = [summary];
  connector.agentThreadDetails.thr_1 = detail;
  return connector;
};

async function openFennelPage() {
  await screen.findByRole("navigation", { name: "agents" });
  await userEvent.click(await screen.findByTestId("agent-more-fennel"));
  return screen.findByTestId("agent-page");
}

describe("agent page — hub A2A threads", () => {
  it("an admin sees a hub thread in the agent's list, opens its read-only transcript, and goes back", async () => {
    const connector = seedThread(new FakeConnector());
    render(<App connector={connector} now={NOW} />);
    await openFennelPage();
    const card = await screen.findByTestId("agent-thread-thr_1");
    expect(card).toHaveTextContent("avatar");
    expect(card).toHaveTextContent("completed");
    expect(card).toHaveTextContent("peer");

    await userEvent.click(card);
    await waitFor(() => expect(window.location.search).toBe("?page=fennel&thread=thr_1"));
    const pane = await screen.findByTestId("session-detail");
    expect(within(pane).getByText("please render the avatar")).toBeInTheDocument();
    expect(within(pane).getByText("rendered")).toBeInTheDocument();
    expect(within(pane).getByTestId("session-status")).toHaveTextContent("completed");
    expect(within(pane).getByTestId("composer-reason")).toHaveTextContent("read-only here");
    // the peer's line is the right-hand counterparty; Fennel's own line is on the left
    expect(pane.querySelector(".item-user")).toHaveTextContent("please render the avatar");
    expect(pane.querySelector(".item-user")?.querySelector(".avatar")).toHaveAttribute("data-testid", "avatar-willow");
    expect(pane.querySelector(".item-assistant")).toHaveTextContent("rendered");

    const back = within(pane).getByTestId("mbar-back");
    expect(back).toHaveAccessibleName("back to Fennel");
    await userEvent.click(back);
    await waitFor(() => expect(window.location.search).toBe("?page=fennel"));
    expect(await screen.findByTestId("agent-page")).toBeInTheDocument();
    expect(await screen.findByTestId("agent-thread-thr_1")).toBeInTheDocument();
  });

  it("restores an open thread from a deep link and its back control returns to the agent page", async () => {
    const connector = seedThread(new FakeConnector());
    window.history.replaceState(null, "", "/?page=fennel&thread=thr_1");
    render(<App connector={connector} now={NOW} />);
    const pane = await screen.findByTestId("session-detail");
    expect(within(pane).getByText("please render the avatar")).toBeInTheDocument();
    expect(window.location.search).toBe("?page=fennel&thread=thr_1");
    await userEvent.click(within(pane).getByTestId("mbar-back"));
    await waitFor(() => expect(window.location.search).toBe("?page=fennel"));
    expect(await screen.findByTestId("agent-page")).toBeInTheDocument();
    expect(await screen.findByTestId("agent-thread-thr_1")).toBeInTheDocument();
  });

  it("never reads or shows hub threads for a non-admin member", async () => {
    const connector = seedThread(new FakeConnector());
    const list = vi.spyOn(connector, "listAgentThreads");
    render(
      <App
        connector={connector}
        me={{ user: { ...DEFAULT_USER, role: "member" }, preferences: {} }}
        now={NOW}
      />,
    );
    await openFennelPage();
    expect(screen.queryByTestId("agent-thread-thr_1")).toBeNull();
    expect(list).not.toHaveBeenCalled();
  });

  it("shows a retry line when the hub thread read fails, and recovers on retry", async () => {
    const connector = seedThread(new FakeConnector());
    connector.threadError = "hub is down";
    render(<App connector={connector} now={NOW} />);
    await openFennelPage();
    await waitFor(() =>
      expect(screen.getByTestId("agent-threads-status")).toHaveTextContent("could not read hub threads — hub is down"),
    );
    connector.threadError = undefined;
    await userEvent.click(within(screen.getByTestId("agent-threads-status")).getByRole("button", { name: "try again" }));
    expect(await screen.findByTestId("agent-thread-thr_1")).toBeInTheDocument();
    expect(screen.queryByTestId("agent-threads-status")).toBeNull();
  });
});
