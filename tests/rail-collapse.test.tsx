// A collapsed left rail is the agent list as avatars only: no tree, no session rows, no names — just
// each agent's face (with its presence, unread and attention marks), a way back out, and the human's
// own avatar. Clicking an agent expands the rail onto that agent's conversation.

import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { readRailCollapsed, writeRailCollapsed } from "../src/lib/prefs";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";
import { setViewport } from "./setup";

afterEach(() => vi.unstubAllGlobals());

const renderApp = () => render(<App connector={new FakeConnector()} now={fixtureNow} />);

describe("the avatar-only collapsed rail", () => {
  it("collapses the left rail to agent avatars and remembers the choice", async () => {
    renderApp();
    const rail = await screen.findByRole("navigation", { name: "agents" });
    expect(within(rail).getByTestId("agent-fennel")).toBeInTheDocument();
    const collapse = screen.getByTestId("rail-collapse");
    expect(collapse).toHaveClass("rail-toggle");
    expect(document.querySelector(".rail-top")).toBeTruthy();

    await userEvent.click(collapse);
    const app = document.querySelector(".app")!;
    expect(app).toHaveClass("is-rail-collapsed", "is-rail-animating");
    expect(screen.queryByTestId("agent-fennel")).toBeNull();
    expect(within(rail).queryByText("Fennel")).toBeNull();

    const fennel = screen.getByTestId("collapsed-agent-fennel");
    expect(fennel).toHaveAccessibleName(/Fennel/);
    expect(within(fennel).getByTestId("avatar-fennel")).toBeInTheDocument();
    // the rail's status facts survive at avatar scale
    expect(within(screen.getByTestId("collapsed-agent-coral")).getByTestId("attention-coral")).toHaveTextContent("1");
    expect(screen.getByTestId("rail-expand")).toHaveClass("rail-toggle");
    // the seam stays reachable at the folded edge
    const foldedHandle = screen.getByTestId("rail-resizer");
    expect(foldedHandle).toHaveAttribute("aria-valuenow", "72");
    expect(foldedHandle).toHaveAttribute("aria-valuemin", "72");
    // the human's avatar is still at the bottom, with the monogram while a portrait loads
    expect(within(screen.getByTestId("rail-user")).getByTestId("avatar-avery")).toHaveTextContent("AQ");
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBe("1");

    // the expand control brings the tree back without changing the conversation
    const header = screen.getByTestId("session-header").textContent;
    await userEvent.click(screen.getByTestId("rail-expand"));
    expect(app).not.toHaveClass("is-rail-collapsed");
    expect(app).toHaveClass("is-rail-animating");
    expect(await screen.findByTestId("agent-fennel")).toBeInTheDocument();
    expect(screen.getByTestId("rail-collapse")).toBeInTheDocument();
    expect(screen.getByTestId("session-header").textContent).toBe(header);
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBeNull();
    expect(screen.getByTestId("rail-resizer")).toHaveAttribute("aria-valuenow", "336");
  });

  it("keeps the resizer active while collapsed, and dragging right pulls it open", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("rail-collapse"));
    const app = document.querySelector(".app")!;
    const handle = screen.getByTestId("rail-resizer");
    expect(app).toHaveClass("is-rail-collapsed");
    expect(handle).toHaveAttribute("aria-valuenow", "72");

    // jsdom has no PointerEvent constructor; a MouseEvent with the pointer fields React reads
    // exercises the same pointer handlers.
    const pointer = (type: "pointerdown" | "pointermove" | "pointerup", x: number, pointerId: number) => {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 0 });
      Object.defineProperty(event, "pointerId", { value: pointerId });
      fireEvent(handle, event);
    };

    // pulling further left does not unfold it
    pointer("pointerdown", 72, 1);
    pointer("pointermove", 60, 1);
    expect(app).toHaveClass("is-rail-collapsed");
    pointer("pointerup", 72, 1);
    expect(app).toHaveClass("is-rail-collapsed");

    // dragging right pulls it open from the remembered width plus the pull; no collapse transition
    // runs during a drag
    pointer("pointerdown", 72, 2);
    pointer("pointermove", 80, 2);
    await waitFor(() => expect(app).not.toHaveClass("is-rail-collapsed"));
    expect(app).not.toHaveClass("is-rail-animating");
    expect(handle).toHaveAttribute("aria-valuenow", "344");
    pointer("pointermove", 100, 2);
    expect(handle).toHaveAttribute("aria-valuenow", "364");
    pointer("pointerup", 100, 2);
    expect(window.localStorage.getItem("aviary.user.avery.railWidth")).toBe("364");
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBeNull();
    expect(screen.getByTestId("agent-fennel")).toBeInTheDocument();
  });

  it("expands a collapsed rail from the keyboard and from a reset", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("rail-collapse"));
    const app = document.querySelector(".app")!;
    const handle = screen.getByTestId("rail-resizer");
    handle.focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(app).not.toHaveClass("is-rail-collapsed");
    expect(app).toHaveClass("is-rail-animating");
    expect(handle).toHaveAttribute("aria-valuenow", "336");
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBeNull();

    await userEvent.click(screen.getByTestId("rail-collapse"));
    handle.focus();
    await userEvent.keyboard("{Home}");
    expect(app).not.toHaveClass("is-rail-collapsed");
    expect(handle).toHaveAttribute("aria-valuenow", "336");
  });

  it("collapses when the rail is dragged or keyed narrower than its minimum", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    const handle = screen.getByTestId("rail-resizer");
    expect(handle).toHaveAttribute("aria-valuemin", "240");
    handle.focus();
    for (let step = 0; step < 7; step += 1) await userEvent.keyboard("{ArrowLeft}");
    expect(document.querySelector(".app")).toHaveClass("is-rail-collapsed");
    expect(screen.getByTestId("collapsed-agent-fennel")).toBeInTheDocument();
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBe("1");
    expect(window.localStorage.getItem("aviary.user.avery.railWidth")).toBe("240");
    await userEvent.click(screen.getByTestId("rail-expand"));
    expect(document.querySelector(".app")).not.toHaveClass("is-rail-collapsed");
    expect(screen.getByTestId("rail-resizer")).toHaveAttribute("aria-valuenow", "240");
  });

  it("opens an agent's newest conversation when its collapsed avatar is clicked", async () => {
    renderApp();
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(screen.getByTestId("rail-collapse"));
    await userEvent.click(screen.getByTestId("collapsed-agent-coral"));

    expect(document.querySelector(".app")).not.toHaveClass("is-rail-collapsed");
    expect(await screen.findByTestId("session-header")).toHaveTextContent("the thread");
    expect(screen.getByTestId("agent-coral").querySelector("button")).toHaveAttribute("aria-expanded", "true");
    await waitFor(() => expect(window.location.search).toContain("agent=coral"));
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBeNull();
  });

  it("keeps the notes-to-self avatar in the collapsed rail and opens the latest note", async () => {
    const connector = new FakeConnector();
    connector.notes.push({
      id: "note_self",
      title: "Talk to self",
      items: [{ id: "entry_1", role: "user", text: "talk to self", at: fixtureNow.toISOString() }],
      createdAt: fixtureNow.toISOString(),
      updatedAt: fixtureNow.toISOString(),
    });
    render(<App connector={connector} now={fixtureNow} />);
    await screen.findByRole("navigation", { name: "agents" });
    await screen.findByTestId("new-note");
    await userEvent.click(screen.getByTestId("rail-collapse"));

    const self = await screen.findByTestId("collapsed-self");
    expect(self).toHaveAccessibleName("Avery Quinn — notes to self");
    expect(within(self).getByTestId("collapsed-self-avatar")).toBeInTheDocument();
    // the human is the first avatar in the strip, before the agents
    const firstAgent = screen.getByTestId("collapsed-agent-fennel").closest("li");
    expect(self.closest("li")?.nextElementSibling).toBe(firstAgent);

    await userEvent.click(self);
    expect(document.querySelector(".app")).not.toHaveClass("is-rail-collapsed");
    expect(await screen.findByTestId("rail-self")).toBeInTheDocument();
    expect(await screen.findByTestId("session-detail")).toHaveClass("note-detail");
    await waitFor(() => expect(window.location.search).toContain("note=note_self"));
    expect(window.localStorage.getItem("aviary.user.avery.railCollapsed")).toBeNull();
  });

  it("restores the collapsed rail from storage and its preference", async () => {
    expect(readRailCollapsed("avery")).toBe(false);
    writeRailCollapsed(true, "avery");
    expect(readRailCollapsed("avery")).toBe(true);
    renderApp();
    expect(await screen.findByTestId("collapsed-agent-fennel")).toBeInTheDocument();
    expect(document.querySelector(".app")).toHaveClass("is-rail-collapsed");
    expect(screen.queryByTestId("rail-collapse")).toBeNull();
    expect(screen.getByTestId("rail-expand")).toBeInTheDocument();
  });

  it("keeps the tree expanded on a phone even when the desktop preference is collapsed", async () => {
    writeRailCollapsed(true, "avery");
    setViewport("narrow");
    renderApp();
    expect(await screen.findByTestId("agent-fennel")).toBeInTheDocument();
    expect(screen.queryByTestId("collapsed-agent-fennel")).toBeNull();
    expect(screen.queryByTestId("rail-expand")).toBeNull();
    expect(screen.queryByTestId("rail-collapse")).toBeNull();
    expect(document.querySelector(".app")).not.toHaveClass("is-rail-collapsed");
  });
});
