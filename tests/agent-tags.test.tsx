// Agent tags end to end through the window: the agent page writes them, the command palette reads the
// same index, and a refusal comes back as a reason while the list stays as it was.

import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents, fixtureNow } from "./fixtures/canonical";
import type { Agent } from "../src/types";

const FAST = { pollMs: 50, settleMs: 90, clockTickMs: 50 };
const fleetWith = (tags: string[] = [], canTag = true): Agent[] =>
  agents.map((agent) => (agent.id === "fennel" ? { ...agent, tags: [...tags], canTag } : agent));

const setup = (fleet: Agent[]) => {
  const connector = new FakeConnector(fleet);
  render(<App connector={connector} now={fixtureNow} timing={FAST} />);
  return connector;
};

const openAgentPage = async () => {
  await screen.findByRole("navigation", { name: "agents" });
  await userEvent.click(await screen.findByTestId("agent-more-fennel"));
  await screen.findByTestId("agent-page");
};

describe("agent tags in the window", () => {
  it("saves a tag on the agent page, and the command center lists and narrows by it", async () => {
    const fleet = fleetWith();
    setup(fleet);
    await openAgentPage();
    expect(screen.getByTestId("agent-tags")).toHaveTextContent("no tags");

    await userEvent.click(screen.getByTestId("add-tag"));
    await userEvent.type(screen.getByLabelText("add tag"), "infra{Enter}");
    await waitFor(() => expect(screen.getByTestId("agent-tags")).toHaveTextContent("infra"));
    expect(fleet.find((agent) => agent.id === "fennel")?.tags).toEqual(["infra"]);

    // the same index feeds the palette, without a reload
    await userEvent.click(screen.getByTestId("command-open"));
    const dialog = await screen.findByRole("dialog", { name: "command palette" });
    await userEvent.click(await within(dialog).findByRole("option", { name: /^#infra/ }));
    expect(within(dialog).getByRole("combobox", { name: "search and commands" })).toHaveValue("#infra");
    expect(within(dialog).getByRole("option", { name: /^Fennel/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /Willow/ })).toBeNull();
  });

  it("removes a tag everywhere it was shown", async () => {
    const fleet = fleetWith(["infra"]);
    setup(fleet);
    await openAgentPage();
    expect(screen.getByTestId("agent-tags")).toHaveTextContent("infra");

    await userEvent.click(screen.getByRole("button", { name: "remove tag infra" }));
    await waitFor(() => expect(screen.getByTestId("agent-tags")).not.toHaveTextContent("infra"));
    expect(fleet.find((agent) => agent.id === "fennel")?.tags).toEqual([]);

    await userEvent.click(screen.getByTestId("command-open"));
    const dialog = await screen.findByRole("dialog", { name: "command palette" });
    expect(within(dialog).queryByRole("option", { name: /^#infra/ })).toBeNull();
  });

  it("rolls back and says why when the bridge refuses", async () => {
    const fleet = fleetWith(["infra"]);
    const connector = setup(fleet);
    connector.tagError = "this agent does not grant manage";
    await openAgentPage();

    await userEvent.click(screen.getByRole("button", { name: "remove tag infra" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("this agent does not grant manage");
    // the list is what it was; the failed save did not take the tag away
    expect(screen.getByTestId("agent-tags")).toHaveTextContent("infra");
    expect(fleet.find((agent) => agent.id === "fennel")?.tags).toEqual(["infra"]);
  });

  it("shows the tags but no editor to someone without the manage grant", async () => {
    setup(fleetWith(["infra"], false));
    await openAgentPage();
    expect(screen.getByTestId("agent-tags")).toHaveTextContent("infra");
    expect(screen.queryByTestId("add-tag")).toBeNull();
    expect(screen.queryByRole("button", { name: /remove tag/ })).toBeNull();
  });
});
