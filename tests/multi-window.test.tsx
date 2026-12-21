// A session is a route, so its own window is just that route: the browser opens a separate tab or
// window on it; the macOS shell asks the main process for another BrowserWindow with the same session
// and login.

import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";
import { setViewport } from "./setup";

afterEach(() => {
  vi.unstubAllGlobals();
  delete (window as { aviaryDesktop?: unknown }).aviaryDesktop;
});

describe("opening a session in a separate window", () => {
  it("opens the current session route in a new browser window or tab", async () => {
    const open = vi.fn();
    vi.stubGlobal("open", open);
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    await screen.findByTestId("session-detail");
    await userEvent.click(await screen.findByTestId("open-session-window"));
    expect(open).toHaveBeenCalledTimes(1);
    const [href, target] = open.mock.calls[0];
    expect(href).toBe(
      `${window.location.origin}/?agent=fennel&runtime=dsh-agent-host%3A9207&session=sess-0002&popout=1`,
    );
    expect(target).toBe("_blank");
  });

  it("asks the macOS shell for a same-origin window instead of window.open", async () => {
    const open = vi.fn();
    const openWindow = vi.fn();
    vi.stubGlobal("open", open);
    (window as { aviaryDesktop?: unknown }).aviaryDesktop = { openWindow };
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    await screen.findByTestId("session-detail");
    await userEvent.click(await screen.findByTestId("open-session-window"));
    expect(open).not.toHaveBeenCalled();
    expect(openWindow).toHaveBeenCalledTimes(1);
    expect(openWindow.mock.calls[0][0]).toContain(`${window.location.origin}/?agent=fennel`);
    expect(openWindow.mock.calls[0][0]).toContain("session=");
    expect(openWindow.mock.calls[0][0]).toContain("popout=1");
  });

  const POPOUT =
    "/?agent=fennel&runtime=dsh-agent-host%3A9207&session=sess-0002&popout=1";

  it("renders a popped-out session without the left panel", async () => {
    window.history.replaceState(null, "", POPOUT);
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    expect(await screen.findByTestId("session-detail")).toBeVisible();
    expect(screen.getByTestId("session-header")).toHaveTextContent("old node failure");
    expect(screen.queryByRole("navigation", { name: "agents" })).toBeNull();
    expect(screen.queryByTestId("rail-resizer")).toBeNull();
    expect(screen.queryByTestId("open-session-window")).toBeNull();
    expect(document.querySelector(".app")).toHaveClass("is-popout");
    await waitFor(() => expect(window.location.search).toContain("popout=1"));
  });

  it("keeps a phone-sized popout on the conversation, with no rail or back control", async () => {
    setViewport("narrow");
    window.history.replaceState(null, "", POPOUT);
    render(<App connector={new FakeConnector()} now={fixtureNow} />);
    expect(await screen.findByTestId("session-detail")).toBeVisible();
    expect(screen.queryByRole("navigation", { name: "agents" })).toBeNull();
    expect(screen.queryByTestId("mbar-back")).toBeNull();
    await waitFor(() => expect(window.location.search).toContain("popout=1"));
  });
});
