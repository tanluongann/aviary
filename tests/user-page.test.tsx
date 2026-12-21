// The user page: the signed-in person's own page, the agent page's frame for a human. Its sessions
// list is every conversation the person takes part in across the fleet — their chats with agents —
// not their private notes to self (those stay on the rail shelf), and it edits the display name the
// rest of the window wears.

import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { writePrivacyMode } from "../src/lib/prefs";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents as rosterAgents, fixtureNow } from "./fixtures/canonical";
import { setViewport } from "./setup";
import type { Connector, Note, NoteItem, Session } from "../src/types";

const NOW = fixtureNow;
const at = (min = 60) => new Date(NOW.getTime() - min * 60_000).toISOString();

const noteItem = (id: string, text: string): NoteItem => ({ id, role: "user", text, at: at() });

function seedNote(connector: FakeConnector, over: Partial<Note> = {}): Note {
  const stamp = over.updatedAt ?? over.createdAt ?? at();
  const note: Note = {
    id: "note_1",
    title: "Ideas",
    items: [],
    createdAt: stamp,
    updatedAt: stamp,
    ...over,
  };
  connector.notes.push(note);
  return note;
}

const session = (id: string, title: string, over: Partial<Session> = {}): Session => ({
  id,
  title,
  primary: false,
  acceptsTurns: true,
  origin: "session",
  status: "idle",
  items: [],
  artifacts: [],
  approvals: [],
  createdAt: at(30),
  updatedAt: at(30),
  asOf: at(30),
  ...over,
});

const FENNEL = "fennel/dsh-agent-host:9207";
const WILLOW = "willow/dsh-agent-host:9205";
const CORAL = "coral/aerie-main";

/** A fleet with one of each kind of session: human chats belong on the page, the rest do not. */
const userSessions = (): Record<string, Session[]> => ({
  [FENNEL]: [
    session("sess-aviary", "Launch checklist", {
      surface: "aviary",
      updatedAt: at(5),
      createdAt: at(50),
      model: { provider: "deepseek-official", model: "deepseek-flash" },
    }),
    session("sess-peer", "peer thing", { surface: "a2a", peer: { id: "dusk", name: "Dusk" }, updatedAt: at(2) }),
    session("sess-dream", "nightly", { surface: "dreaming", acceptsTurns: false, updatedAt: at(1) }),
    session("sess-system", "system", { surface: "other", acceptsTurns: false, updatedAt: at(1) }),
    session("sess-task", "task inside chat", {
      origin: "task",
      acceptsTurns: false,
      updatedAt: at(1),
      lineage: { parentId: "sess-aviary" },
    }),
    session("sess-closed", "Old closed chat", { surface: "aviary", closed: true, updatedAt: at(40) }),
  ],
  [WILLOW]: [
    session("sess-feishu", "Feishu thread about invoices", {
      surface: "feishu",
      acceptsTurns: false,
      updatedAt: at(10),
      createdAt: at(60),
    }),
    session("sess-willow-aviary", "Rollout window", { surface: "aviary", updatedAt: at(15) }),
  ],
  [CORAL]: [
    session("sess-main", "the thread", { primary: true, updatedAt: at(3) }),
    session("task-ci", "CI sweep", { origin: "task", acceptsTurns: false, updatedAt: at(0), lineage: { parentId: "sess-main" } }),
  ],
});

const renderApp = (connector: Connector = new FakeConnector()) => render(<App connector={connector} now={NOW} />);

async function openUserPage(connector: FakeConnector) {
  // seed a note so the notes routes exist and the rail's user group is rendered
  if (!connector.notes.length) seedNote(connector, { id: "note_base", title: "Base", items: [] });
  renderApp(connector);
  await screen.findByTestId("new-note");
  await userEvent.click(screen.getByTestId("user-more"));
  return screen.findByTestId("user-page");
}

const sessionIds = (page: HTMLElement) =>
  [...page.querySelectorAll('[data-testid="user-session-list"] > li')].map(
    (row) => row.querySelector("button[data-testid^='user-session-']")?.getAttribute("data-testid") ?? "",
  );

describe("the user page", () => {
  it("opens from the rail's more action and lists every session with the user across agents", async () => {
    const connector = new FakeConnector(rosterAgents, userSessions());
    seedNote(connector, {
      id: "note_1",
      title: "Ideas",
      tags: ["work", "ideas"],
      items: [noteItem("entry_1", "private thought")],
    });
    renderApp(connector);
    // wait for the fleet to land before clicking the rail action (the loading skeleton is replaced)
    await screen.findByTestId("agent-fennel");
    const more = await screen.findByTestId("user-more");
    expect(more).toHaveAccessibleName("open Avery Quinn page");
    await userEvent.click(more);

    const page = await screen.findByTestId("user-page");
    expect(within(page).getByTestId("user-name")).toHaveTextContent("Avery Quinn");
    expect(within(page).getByText("you · sessions with agents")).toBeInTheDocument();
    expect(within(page).getByRole("heading", { name: "sessions" })).toBeInTheDocument();
    expect(within(page).getByTestId("user-note-tags")).toHaveTextContent("work");
    expect(within(page).getByTestId("user-note-tags")).toHaveTextContent("ideas");

    // Human chats from every harness and surface, newest first — not notes, peer, dream, internal
    // or task rows.
    expect(sessionIds(page)).toEqual([
      "user-session-coral-sess-main",
      "user-session-fennel-sess-aviary",
      "user-session-willow-sess-feishu",
      "user-session-willow-sess-willow-aviary",
      "user-session-fennel-sess-closed",
    ]);
    expect(page).not.toHaveTextContent("peer thing");
    expect(page).not.toHaveTextContent("nightly");
    expect(page).not.toHaveTextContent("CI sweep");
    expect(page).not.toHaveTextContent("private thought");
    expect(within(page).getByText("5 sessions")).toBeInTheDocument();
    expect(within(page).getByText("4 open")).toBeInTheDocument();
    expect(within(page).getByText("1 closed")).toBeInTheDocument();

    const first = within(page).getByTestId("user-session-fennel-sess-aviary");
    expect(first).toHaveTextContent("Launch checklist");
    expect(first).toHaveTextContent("Fennel");
    expect(first).toHaveTextContent("aviary");
    expect(first).toHaveTextContent("deepseek-flash");
    expect(first.querySelector('[data-testid="avatar-fennel"]')).toBeInTheDocument();
    expect(within(page).getByTestId("user-session-fennel-sess-closed")).toHaveTextContent("closed");
    expect(within(page).getByTestId("user-session-willow-sess-feishu")).toHaveTextContent("feishu");
    expect(within(page).getByTestId("user-session-coral-sess-main")).toHaveTextContent("Coral");

    const search = within(page).getByRole("searchbox", { name: "search sessions" });
    await userEvent.type(search, "invoice");
    expect(sessionIds(page)).toEqual(["user-session-willow-sess-feishu"]);
    await userEvent.clear(search);
    await userEvent.type(search, "Coral");
    expect(sessionIds(page)).toEqual(["user-session-coral-sess-main"]);
    await userEvent.clear(search);
    await userEvent.type(search, "nothing-matches-this");
    expect(sessionIds(page)).toEqual([]);
    expect(within(page).getByTestId("user-sessions-empty")).toHaveTextContent("no sessions match that search");
    await userEvent.clear(search);

    await waitFor(() => expect(window.location.search).toBe("?view=you"));
    await userEvent.click(within(page).getByTestId("user-session-fennel-sess-aviary"));
    const detail = await screen.findByTestId("session-detail");
    await waitFor(() => expect(window.location.search).toContain("agent=fennel"));
    expect(window.location.search).toContain("session=sess-aviary");
    expect(detail).toHaveTextContent("Launch checklist");
    expect(detail).not.toHaveClass("note-detail");
  });

  it("changes the display name on the user page and wears it across the window", async () => {
    const connector = new FakeConnector();
    const page = await openUserPage(connector);
    expect(connector.user.name).toBe("Avery Quinn");

    await userEvent.click(within(page).getByTestId("user-name-edit"));
    const input = within(page).getByLabelText("display name");
    expect(input).toHaveValue("Avery Quinn");
    expect(input).toHaveFocus();
    await userEvent.clear(input);
    await userEvent.type(input, "  Avery Quinn  ");
    await userEvent.click(within(page).getByTestId("user-name-save"));

    await waitFor(() => expect(connector.user.name).toBe("Avery Quinn"));
    expect(await within(page).findByTestId("user-name")).toHaveTextContent("Avery Quinn");
    expect(screen.getByTestId("rail-self-btn")).toHaveAccessibleName("Avery Quinn — notes to self");
    expect(screen.getByTestId("rail-self-btn")).toHaveTextContent("Avery Quinn");
    expect(screen.getByTestId("rail-user")).toHaveTextContent("Avery Quinn");
    expect(screen.getByTestId("user-more")).toHaveAccessibleName("open Avery Quinn page");

    // editing again starts from the saved value
    await userEvent.click(within(page).getByTestId("user-name-edit"));
    expect(within(page).getByLabelText("display name")).toHaveValue("Avery Quinn");
  });

  it("cancels a name edit on Escape and refuses an empty name before the bridge", async () => {
    const connector = new FakeConnector();
    const page = await openUserPage(connector);

    await userEvent.click(within(page).getByTestId("user-name-edit"));
    const input = within(page).getByLabelText("display name");
    await userEvent.clear(input);
    await userEvent.type(input, "Temporary");
    await userEvent.keyboard("{Escape}");
    expect(within(page).getByTestId("user-name")).toHaveTextContent("Avery Quinn");
    expect(within(page).queryByLabelText("display name")).toBeNull();
    expect(connector.user.name).toBe("Avery Quinn");

    await userEvent.click(within(page).getByTestId("user-name-edit"));
    await userEvent.clear(within(page).getByLabelText("display name"));
    await userEvent.click(within(page).getByTestId("user-name-save"));
    expect(await within(page).findByRole("alert")).toHaveTextContent("a display name is required");
    expect(within(page).queryByTestId("user-name")).toBeNull();
    expect(connector.user.name).toBe("Avery Quinn");
  });

  it("keeps the old name and says why when the bridge refuses", async () => {
    const connector = new FakeConnector();
    const page = await openUserPage(connector);
    connector.profileError = "that display name is not allowed";

    await userEvent.click(within(page).getByTestId("user-name-edit"));
    const input = within(page).getByLabelText("display name");
    await userEvent.clear(input);
    await userEvent.type(input, "Someone Else");
    await userEvent.click(within(page).getByTestId("user-name-save"));

    expect(await within(page).findByRole("alert")).toHaveTextContent("that display name is not allowed");
    expect(connector.user.name).toBe("Avery Quinn");
    expect(within(page).getByLabelText("display name")).toHaveValue("Someone Else");
    expect(screen.getByTestId("rail-self-btn")).toHaveAccessibleName("Avery Quinn — notes to self");
  });

  it("offers no display-name editor on a connector without updateMe", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_base", title: "Base", items: [] });
    (connector as unknown as { updateMe?: unknown }).updateMe = undefined;
    renderApp(connector);
    await screen.findByTestId("new-note");
    await userEvent.click(screen.getByTestId("user-more"));
    const page = await screen.findByTestId("user-page");
    expect(within(page).getByTestId("user-name")).toHaveTextContent("Avery Quinn");
    expect(within(page).queryByTestId("user-name-edit")).toBeNull();
  });

  it("keeps sensitive notes and sessions off the page in public mode", async () => {
    writePrivacyMode("public", "avery");
    const connector = new FakeConnector(rosterAgents, {
      [FENNEL]: [
        session("sess-secret", "Private talk", { surface: "aviary", tags: ["nsfw"], updatedAt: at(1) }),
        session("sess-clean", "Public talk", { surface: "aviary", updatedAt: at(2) }),
      ],
    });
    seedNote(connector, {
      id: "note_secret",
      title: "Secret",
      tags: ["nsfw"],
      items: [noteItem("entry_1", "hidden thought")],
    });
    seedNote(connector, {
      id: "note_clean",
      title: "Clean",
      updatedAt: at(1),
      items: [noteItem("entry_2", "visible thought")],
    });
    renderApp(connector);
    await screen.findByTestId("user-more");
    await userEvent.click(screen.getByTestId("user-more"));
    const page = await screen.findByTestId("user-page");

    expect(within(page).getByTestId("user-session-fennel-sess-clean")).toBeInTheDocument();
    expect(within(page).queryByTestId("user-session-fennel-sess-secret")).toBeNull();
    expect(page).not.toHaveTextContent("Private talk");
    expect(within(page).getByTestId("user-note-tags")).not.toHaveTextContent("nsfw");
    expect(page).not.toHaveTextContent("Secret");
    expect(page).toHaveTextContent("1 session");
    expect(page).toHaveTextContent("1 note");
    await userEvent.type(within(page).getByRole("searchbox", { name: "search sessions" }), "Private");
    expect(within(page).getByTestId("user-sessions-empty")).toBeInTheDocument();
  });

  it("opens from the command palette", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Palette note", items: [] });
    renderApp(connector);
    await screen.findByTestId("new-note");
    await userEvent.click(screen.getByTestId("command-open"));
    const dialog = await screen.findByRole("dialog", { name: "command palette" });
    await userEvent.type(within(dialog).getByRole("combobox", { name: "search and commands" }), "your page");
    const option = await within(dialog).findByRole("option", { name: /^Your page/ });
    expect(option).toHaveTextContent("your sessions · 6 sessions · display name");
    await userEvent.click(option);
    expect(await screen.findByTestId("user-page")).toBeInTheDocument();
  });

  it("returns to the route that opened it on Back and deep-links ?view=you even with no agents", async () => {
    const connector = new FakeConnector();
    const page = await openUserPage(connector);
    expect(page).toBeInTheDocument();
    expect(sessionIds(page).length).toBeGreaterThan(0);
    await waitFor(() => expect(window.location.search).toBe("?view=you"));
    await userEvent.click(screen.getByRole("button", { name: "back" }));
    await waitFor(() => expect(screen.queryByTestId("user-page")).toBeNull());
    expect(window.location.search).not.toContain("view=you");

    // a bridge with no agents and notes still has the person's page as a route
    const solo = new FakeConnector([], {});
    seedNote(solo, { id: "note_solo", title: "Solo", items: [noteItem("entry_1", "alone")] });
    window.history.replaceState(null, "", "/?view=you");
    const second = renderApp(solo);
    const soloPage = await screen.findByTestId("user-page");
    expect(within(soloPage).getByTestId("user-sessions-empty")).toHaveTextContent("no sessions with you yet");
    expect(within(soloPage).queryByTestId("user-session-list")).toBeNull();
    await waitFor(() => expect(window.location.search).toBe("?view=you"));
    second.unmount();
  });

  it("opens on a phone and comes back to the rail", async () => {
    setViewport("narrow");
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Phone note", items: [noteItem("entry_1", "read on the phone")] });
    renderApp(connector);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("user-more"));
    expect(await screen.findByTestId("user-page")).toBeVisible();
    await waitFor(() => expect(window.location.search).toBe("?view=you"));
    await userEvent.click(screen.getByRole("button", { name: "back" }));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "agents" })).toBeVisible());
  });
});
