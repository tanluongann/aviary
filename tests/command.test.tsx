// The command palette: Cmd/Ctrl+K from anywhere or the rail's search control, one filtered list over
// actions, new sessions, agents and the archive. The keyboard is the contract (arrows, enter, escape).

import { describe, expect, it } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents, fixtureNow } from "./fixtures/canonical";

const openViaButton = async () => {
  render(<App connector={new FakeConnector()} now={fixtureNow} />);
  await screen.findByRole("navigation", { name: "agents" });
  await userEvent.click(screen.getByTestId("command-open"));
  return screen.getByRole("dialog", { name: "command palette" });
};

describe("the command palette", () => {
  it("opens from the rail and lists actions, new sessions, agents and the archive", async () => {
    const dialog = await openViaButton();
    expect(within(dialog).getByRole("combobox", { name: "search and commands" })).toHaveFocus();
    expect(within(dialog).getByText("actions")).toBeInTheDocument();
    expect(within(dialog).getByText("new session")).toBeInTheDocument();
    expect(within(dialog).getByText("agents")).toBeInTheDocument();
    expect(within(dialog).getByText("sessions")).toBeInTheDocument();
  });

  it("opens from Cmd+K and runs the first match with Enter", async () => {
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    fireEvent.keyDown(window, { key: "k", metaKey: true });
    const dialog = await screen.findByRole("dialog", { name: "command palette" });
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "settings");
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByTestId("settings")).toBeInTheDocument();
    expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull();
  });

  it("searches the archive and opens the chosen session", async () => {
    const dialog = await openViaButton();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "digest at 04:30");
    await userEvent.click(await within(dialog).findByRole("option", { name: /^digest at 04:30/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
    expect(within(await screen.findByTestId("session-header")).getByText("digest at 04:30")).toBeInTheDocument();
  });

  it("opens the agent overview from an agent row", async () => {
    const dialog = await openViaButton();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "fennel");
    await userEvent.click(await within(dialog).findByRole("option", { name: /^Fennel/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
    const page = await screen.findByTestId("agent-page");
    expect(within(page).getByRole("heading", { name: "Fennel" })).toBeInTheDocument();
  });

  it("creates a new session from the palette and opens it", async () => {
    const dialog = await openViaButton();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "new session fennel");
    await userEvent.click(await within(dialog).findByRole("option", { name: /New session — Fennel/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
    await waitFor(() =>
      expect(within(screen.getByTestId("session-header")).getByText("(untitled session)")).toBeInTheDocument(),
    );
  });

  it("closes with Escape", async () => {
    await openViaButton();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull();
  });

  it("finds a command from non-contiguous letters and ranks the best match first", async () => {
    const dialog = await openViaButton();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "opst");
    expect(await within(dialog).findByRole("option", { name: /Open settings/ })).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, "theme");
    expect(within(dialog).getByRole("option", { selected: true })).toHaveTextContent(/Switch to (dark|light) theme/);
  });

  it("matches a multi-word query fuzzily and keeps the best row active", async () => {
    const dialog = await openViaButton();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "nw fel");
    expect(await within(dialog).findByRole("option", { name: /New session — Fennel/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("option", { selected: true })).toHaveTextContent(/New session — Fennel/);
  });

  it("finds an archive row by a fuzzy title, and says when nothing matches", async () => {
    const dialog = await openViaButton();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "rls trg");
    expect(await within(dialog).findByRole("option", { name: /Release triage/ })).toBeInTheDocument();
    await userEvent.clear(field);
    await userEvent.type(field, "zzzz");
    expect(within(dialog).getByText("no matches")).toBeInTheDocument();
  });
});

describe("the command palette uses agent tags", () => {
  /** two agents carry tags; the rest do not, so narrowing has something to hide */
  const tagged = () =>
    agents.map((agent) =>
      agent.id === "fennel"
        ? { ...agent, tags: ["infra"] }
        : agent.id === "coral"
          ? { ...agent, tags: ["infra", "media"] }
          : agent,
    );
  const openTagged = async () => {
    render(<App connector={new FakeConnector(tagged())} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("command-open"));
    return screen.getByRole("dialog", { name: "command palette" });
  };

  it("lists a tag row, and choosing it narrows the palette without closing it", async () => {
    const dialog = await openTagged();
    expect(within(dialog).getByText("tags")).toBeInTheDocument();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.click(await within(dialog).findByRole("option", { name: /^#infra/ }));

    // still open, and the query itself is the filter
    expect(screen.getByRole("dialog", { name: "command palette" })).toBeInTheDocument();
    expect(field).toHaveValue("#infra");
    expect(within(dialog).getByRole("option", { name: /^Fennel/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /Willow/ })).toBeNull();
    expect(within(dialog).queryByRole("option", { name: /^#media/ })).toBeNull();
  });

  it("finds an agent by its tag, with the agent's conversations", async () => {
    const dialog = await openTagged();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "infra");
    expect(within(dialog).getByRole("option", { name: /^#infra/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("option", { name: /^Fennel/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /Willow/ })).toBeNull();
    // the archive is filtered too: only tagged agents' sessions survive
    expect(within(dialog).queryByRole("option", { name: /digest at 04:30/ })).toBeNull();
  });

  it("matches a tag fuzzily as #inf", async () => {
    const dialog = await openTagged();
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "#inf");
    expect(await within(dialog).findByRole("option", { name: /^#infra/ })).toBeInTheDocument();
    expect(within(dialog).getByRole("option", { name: /^Fennel/ })).toBeInTheDocument();
    expect(within(dialog).queryByRole("option", { name: /Willow/ })).toBeNull();
  });
});
