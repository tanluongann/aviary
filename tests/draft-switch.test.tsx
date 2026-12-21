// A typed but unsent message is a draft per chat: switching chats or reloading the window finds it
// in the field, and sending clears it.

import { describe, expect, it } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { readDraft } from "../src/lib/drafts";
import { readKey } from "../src/lib/unread";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";

const RUNTIME = "dsh-agent-host:9207";
const RUNNING = "sess-0002";
const IDLE = "sess-0001";
const RUNNING_SCOPE = readKey("fennel", RUNTIME, RUNNING);
const IDLE_SCOPE = readKey("fennel", RUNTIME, IDLE);
const renderApp = () => render(<App connector={new FakeConnector()} now={fixtureNow} />);

describe("the composer keeps a draft per chat", () => {
  it("restores the text after a chat switch and a reload, and clears it on send", async () => {
    const first = renderApp();
    await screen.findByTestId("session-detail");
    // the app opens on the running Fennel chat
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
    await userEvent.type(screen.getByLabelText("message"), "keep this thought");
    expect(readDraft(RUNNING_SCOPE, "avery")).toBe("keep this thought");

    // another chat has an empty field of its own
    await userEvent.click(screen.getByTestId(`session-${IDLE}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage"));
    await waitFor(() => expect(screen.getByLabelText("message")).toHaveValue(""));
    await userEvent.type(screen.getByLabelText("message"), "second chat draft");

    // coming back finds the first chat's words
    await userEvent.click(screen.getByTestId(`session-${RUNNING}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure"));
    expect(screen.getByLabelText("message")).toHaveValue("keep this thought");

    // sending clears the draft
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(screen.getByLabelText("message")).toHaveValue(""));
    expect(readDraft(RUNNING_SCOPE, "avery")).toBe("");

    // a reload keeps the other chat's draft (the window remembered that chat too)
    first.unmount();
    renderApp();
    await screen.findByTestId("session-detail");
    await userEvent.click(await screen.findByTestId(`session-${IDLE}`));
    await waitFor(() => expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage"));
    expect(screen.getByLabelText("message")).toHaveValue("second chat draft");
    expect(readDraft(IDLE_SCOPE, "avery")).toBe("second chat draft");
  });
});
