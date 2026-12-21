// A failed turn stays in the harness's session detail until a newer turn clears it; a chat that
// cannot send (Maple's plugin is down) would otherwise keep "needs attention" forever. Acknowledging
// clears the alert everywhere for this person, survives a reload, and a later failure alerts again.

import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { readAcks } from "../src/lib/acks";
import { readKey } from "../src/lib/unread";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents, fixtureNow, fixtureSessions } from "./fixtures/canonical";
import type { Session } from "../src/types";

const MAPLE_KEY = "maple/dsh-agent-host:9206";
const MAPLE_SESSION = "sess-0004";
const SCOPE = readKey("maple", "dsh-agent-host:9206", MAPLE_SESSION);

const failedSessions = (at: string): Record<string, Session[]> => ({
  ...fixtureSessions,
  [MAPLE_KEY]: fixtureSessions[MAPLE_KEY].map((session) =>
    session.id === MAPLE_SESSION
      ? {
          ...session,
          status: "idle",
          lastError: { message: "Insufficient Balance", code: "QUOTA", turn: 12, at },
        }
      : session,
  ),
});

const openMaple = () =>
  window.history.replaceState(
    null,
    "",
    `/?agent=maple&runtime=dsh-agent-host:9206&session=${MAPLE_SESSION}`,
  );

describe("acknowledging a failed turn", () => {
  it("clears the alert and the card everywhere, remembers it, and alerts again on a new failure", async () => {
    openMaple();
    const connector = new FakeConnector(agents, failedSessions("2026-12-16T07:00:00.000Z"));
    const first = render(<App connector={connector} now={fixtureNow} />);
    // Maple's session is read-only (send:false), so there is nothing to resend — acknowledge is the way out
    const card = await screen.findByTestId("turn-error");
    expect(card).toHaveTextContent("Insufficient Balance");
    expect(within(card).queryByRole("button", { name: "resend the message" })).toBeNull();
    expect(await screen.findByTestId("attention-maple")).toHaveTextContent("1");
    expect(screen.getByTestId("agent-status-maple")).toHaveTextContent("needs attention");

    await userEvent.click(within(card).getByRole("button", { name: "acknowledge" }));
    await waitFor(() => expect(screen.queryByTestId("turn-error")).toBeNull());
    expect(screen.queryByTestId("attention-maple")).toBeNull();
    expect(screen.getByTestId("agent-status-maple")).toHaveTextContent("idle");
    expect(readAcks("avery")[SCOPE]).toHaveLength(1);
    await waitFor(() => expect(connector.acks[SCOPE]).toHaveLength(1));
    first.unmount();

    // the acknowledgement outlives a reload
    openMaple();
    const second = render(
      <App connector={new FakeConnector(agents, failedSessions("2026-12-16T07:00:00.000Z"))} now={fixtureNow} />,
    );
    await screen.findByTestId("session-detail");
    await waitFor(() => expect(screen.queryByTestId("turn-error")).toBeNull());
    expect(screen.queryByTestId("attention-maple")).toBeNull();
    second.unmount();

    // a later failed turn has a new signature and shows the alert again
    openMaple();
    render(<App connector={new FakeConnector(agents, failedSessions("2026-12-16T09:00:00.000Z"))} now={fixtureNow} />);
    expect(await screen.findByTestId("turn-error")).toHaveTextContent("Insufficient Balance");
    expect(await screen.findByTestId("attention-maple")).toHaveTextContent("1");
  });
});
