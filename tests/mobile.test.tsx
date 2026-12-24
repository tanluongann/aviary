// SPEC §5.6 — the phone is the tree and the detail, not three squeezed panes. These tests run the real
// App with the layout query flipped, so the drill-down and the history entry are exercised the way a
// phone exercises them.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";
import { NARROW_BREAKPOINT_PX, WIDE_BREAKPOINT_PX } from "../src/lib/useNarrow";
import { setViewport } from "./setup";

const NOW = fixtureNow;
const IDLE = "session-sess-0001";

const phone = () => {
  setViewport("narrow");
  return render(<App connector={new FakeConnector()} now={NOW} />);
};

describe("Phone layout — the tree, then the detail over it", () => {
  it("lands on the tree with the first agent open, not on a transcript", async () => {
    phone();
    expect(await screen.findByRole("heading", { name: "agents" })).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByTestId("agent-fennel").querySelector("button")).toHaveAttribute("aria-expanded", "true"),
    );
    expect(await screen.findByTestId(IDLE)).toBeInTheDocument();
    // the transcript is mounted but not this screen: hidden, so out of the a11y tree and tab order
    expect(screen.getByTestId("session-detail")).not.toBeVisible();
    expect(screen.queryByTestId("mbar-back")).toBeNull();
  });

  it("keeps the human and the window controls in the rail footer on a phone", async () => {
    phone();
    const rail = await screen.findByRole("navigation", { name: "agents" });
    expect(within(rail).getByTestId("rail-user")).toHaveTextContent("Avery Quinn");
    expect(within(rail).getByTestId("command-open").closest(".rail-foot")).toBeTruthy();
    expect(within(rail).getByTestId("open-settings")).toBeInTheDocument();
    expect(within(rail).getByTestId("scheme-toggle")).toBeInTheDocument();
    expect(within(rail).queryByText("aviary")).toBeNull();
  });

  it("opens a phone deep link on the conversation, not the tree", async () => {
    window.history.replaceState(null, "", `/?agent=fennel&runtime=dsh-agent-host:9207&session=${IDLE.replace(/^session-/, "")}`);
    phone();
    expect(await screen.findByTestId("session-detail")).toBeVisible();
    expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage");
  });

  it("opens an agent overview from a row and comes back to the tree", async () => {
    phone();
    await screen.findByRole("heading", { name: "agents" });
    await userEvent.click(screen.getByTestId("agent-more-fennel"));
    expect(screen.getByTestId("agent-page")).toBeVisible();
    expect(screen.getByTestId("agent-page")).toHaveTextContent("Fennel");
    await waitFor(() => expect(window.location.search).toBe("?page=fennel"));
    await userEvent.click(screen.getByRole("button", { name: "back" }));
    await waitFor(() => expect(screen.getByRole("navigation", { name: "agents" })).toBeVisible());
    expect(window.location.search).not.toContain("page=");
  });

  it("opens a session as its own screen and returns to the tree with focus on the row", async () => {
    phone();
    await userEvent.click(await screen.findByTestId(IDLE));
    expect(screen.getByTestId("session-detail")).toBeVisible();
    expect(screen.getByTestId("session-header")).toHaveTextContent("Release triage");
    await waitFor(() => expect(window.location.search).toContain("session="));
    expect(window.location.search).not.toContain("screen=tree");

    await userEvent.click(screen.getByTestId("mbar-back"));
    await waitFor(() => expect(screen.getByTestId("session-detail")).not.toBeVisible());
    expect(screen.getByTestId(IDLE)).toHaveFocus();
    await waitFor(() => expect(window.location.search).toContain("screen=tree"));
  });

  it("pushes the detail in from the right and slides it back out", async () => {
    phone();
    await userEvent.click(await screen.findByTestId(IDLE));
    const pane = document.querySelector("main.right") as HTMLElement;
    expect(pane.className).toContain("is-sliding-in");
    await waitFor(() => expect(pane.className).not.toContain("is-sliding-in"), { timeout: 1200 });
    await userEvent.click(screen.getByTestId("mbar-back"));
    await waitFor(() => expect(pane.className).toContain("is-sliding-out"));
    await waitFor(() => expect(screen.getByTestId("session-detail")).not.toBeVisible());
    expect(pane.hidden).toBe(true);
  });

  it("expands and collapses another agent inline — there is no sheet to open", async () => {
    phone();
    await screen.findByRole("heading", { name: "agents" });
    await userEvent.click(screen.getByRole("button", { name: /^Willow/ }));
    const group = await screen.findByRole("list", { name: "sessions — Willow" });
    expect(within(group).getByTestId("session-sess-held")).toHaveTextContent("image pipeline review");

    await userEvent.click(screen.getByRole("button", { name: /^Willow/ }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "sessions — Willow" })).toBeNull());
  });

  it("puts the agent and the conversation in the same header, not in a bar above it", async () => {
    phone();
    await userEvent.click(await screen.findByTestId(IDLE));
    const header = screen.getByTestId("session-header");
    const identity = within(header).getByTestId("mbar-agent");
    expect(identity).toHaveTextContent("Fennel");
    expect(identity).toHaveTextContent("dsh · fennel");
    expect(header).toHaveTextContent("Release triage");
    expect(within(header).getByTestId("mbar-back")).toBeInTheDocument();
    expect(screen.queryByTestId("session-agent")).toBeNull();
    // no second header band remains above the conversation
    expect(document.querySelector(".mbar")).toBeNull();
  });

  it("gives the bar the same avatar the tree has — one agent, one colour", async () => {
    // the bar used to fall back to the hue hashed from the id (75°), not the agent's declared one (165°);
    // at the old chroma the two looked alike, and nobody saw it until a screenshot at a higher one
    phone();
    await userEvent.click(await screen.findByTestId(IDLE));
    const inBar = within(screen.getByTestId("mbar-agent")).getByTestId("avatar-fennel");
    // the tree is `hidden` while the detail is up, and a hidden node has no accessible name — so it is
    // found by its markup rather than by role
    const inTree = within(document.querySelector("nav.rail") as HTMLElement).getByTestId("avatar-fennel");
    expect(inBar.style.getPropertyValue("--avatar-hue")).toBe(inTree.style.getPropertyValue("--avatar-hue"));
    expect(inBar.style.getPropertyValue("--avatar-hue")).toBe("165"); // Fennel's declared hue
  });

  it("keeps a half-typed message alive across a drill-in and back", async () => {
    phone();
    await userEvent.click(await screen.findByTestId(IDLE));
    await userEvent.type(screen.getByLabelText("message"), "half a thought");
    await userEvent.click(screen.getByTestId("mbar-back"));
    await userEvent.click(await screen.findByTestId(IDLE));
    expect(screen.getByLabelText("message")).toHaveValue("half a thought");
  });

  it("flags an unreachable runtime in the reading pane and turns the composer off", async () => {
    phone();
    await userEvent.click(await screen.findByRole("button", { name: /^Hazel/ }));
    const group = await screen.findByRole("list", { name: "sessions — Hazel" });
    await userEvent.click(within(group).getAllByRole("button")[0]);

    expect(screen.getByTestId("unreachable-banner")).toHaveTextContent("dsh on agent-host is unreachable");
    expect(screen.getByTestId("composer-reason")).toHaveTextContent("nothing here is live");
  });

  it("makes a new session straight into its own screen, and returns to its row", async () => {
    setViewport("narrow");
    render(<App connector={new FakeConnector(undefined, undefined, 0, undefined, { projections: true })} now={NOW} />);
    await screen.findByRole("navigation", { name: "agents" });
    await userEvent.click(await screen.findByTestId("new-session-fennel"));
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeVisible());
    expect(screen.getByTestId("session-header")).toHaveTextContent("(untitled session)");
    expect(screen.getByLabelText("message")).toHaveFocus();

    await userEvent.click(screen.getByTestId("mbar-back"));
    await waitFor(() => expect(screen.getByTestId("session-detail")).not.toBeVisible());
    // the tree shows the session the harness made, and focus is on its row
    expect(screen.getByTestId("session-new-1")).toHaveFocus();
  });
});

describe("Layout contract", () => {
  it("keeps the CSS breakpoint and the JS breakpoint identical", () => {
    const css = readFileSync(join(__dirname, "..", "src", "styles.css"), "utf8");
    const widths = [...css.matchAll(/@media \(max-width: (\d+)px\)/g)].map((m) => Number(m[1]));
    // one breakpoint, even when its rules are split into more than one block
    expect(new Set(widths)).toEqual(new Set([NARROW_BREAKPOINT_PX]));
    // the content panel's column has its own, wide breakpoint; the same rule applies
    const wide = [...css.matchAll(/@media \(min-width: (\d+)px\)/g)].map((m) => Number(m[1]));
    expect(wide).toEqual([WIDE_BREAKPOINT_PX]);
  });

  it("keeps each column's header independent and leaves the rail without one", () => {
    const css = readFileSync(join(__dirname, "..", "src", "styles.css"), "utf8");
    // 2026-12-17: the chat header may wrap taller on a narrow window; the rail has no header and the
    // content panel keeps its own height instead of following the chat band.
    expect(css).not.toContain("chat-head-h");
    expect(css).not.toMatch(/\.pane-head\s*\{/);
    expect(css).toMatch(/\.detail-head\s*\{[^}]*min-height:\s*var\(--detail-head-h\)/);
    expect(css).toMatch(/\.content-head\s*\{[^}]*height:\s*var\(--head-h\)/);
    // the macOS shell still reserves a top strip for the traffic lights and the rail toggle
    expect(css).toMatch(/html\.is-desktop \.rail-top\s*\{[^}]*-webkit-app-region:\s*drag/);
    expect(css).toMatch(/html\.is-desktop \.rail-toggle\s*\{[^}]*left:\s*86px[^}]*-webkit-app-region:\s*no-drag/);
    // the toggle shares the header band's vertical centre with the right-pane controls
    expect(css).toMatch(/\.rail-toggle\s*\{[^}]*top:\s*calc\(\(var\(--head-h\) - 28px\) \/ 2\)/);
  });

  it("centres the tree's elbow on the row and draws the active thread over the guide", () => {
    const css = readFileSync(join(__dirname, "..", "src", "styles.css"), "utf8");
    // 2026-12-09: the fixed first-line tick put the elbow above the row (and the bubble) centre.
    expect(css).not.toContain("--guide-tick-y");
    expect(css).toMatch(/\.tree-sessions li::after\s*\{[^}]*top:\s*calc\(50% - 0\.5px\)/);
    expect(css).toMatch(/\.tree-sessions li:last-child::before\s*\{[^}]*height:\s*calc\(50% \+ 0\.5px\)/);
    // the base last L and the active L share the rounded corner; the thread is the guide's weight
    expect(css).toMatch(/\.tree-sessions li:last-child::before\s*\{[^}]*border-bottom-left-radius:\s*var\(--tree-corner\)/);
    expect(css).toMatch(/\.tree-thread\s*\{[^}]*width:\s*1px[^}]*background:\s*var\(--guide-active\)/);
    expect(css).toMatch(/\.tree-thread\.is-to\s*\{[^}]*border-bottom-left-radius:\s*var\(--tree-corner\)/);
    // 2026-12-09: the highlight is static; per-row segments cannot animate as one continuous line
    expect(css).not.toContain("thread-draw");
    expect(css).not.toContain("thread-fade-in");
    expect(css).not.toContain("is-leaving");
    expect(css).not.toMatch(/\.tree-thread\s*\{[^}]*animation:/);
  });

  it("shows the tree and the reading pane side by side on a laptop, with no phone bar", async () => {
    render(<App connector={new FakeConnector()} now={NOW} />);
    expect(await screen.findByRole("navigation", { name: "agents" })).toBeVisible();
    expect(screen.queryByTestId("mbar-back")).toBeNull();
    await waitFor(() => expect(screen.getByTestId("session-detail")).toBeVisible());
  });
});
