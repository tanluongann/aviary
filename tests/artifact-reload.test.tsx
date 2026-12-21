// A reload must not lose a session's artifacts. Production sends the transcript detail with artifact
// metadata only (no HTML); the panel restores its tabs from that metadata and fetches the document
// itself. This pins that path: a saved tab comes back, the HTML arrives through the bundle, and the
// home tab still lists the artifact for reopening.

import { describe, expect, it } from "vitest";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { writeFleetCache } from "../src/lib/fleetCache";
import { readContentStore, writeContentStore } from "../src/lib/contentStore";
import { writeTranscriptCache } from "../src/lib/transcriptCache";
import { readKey } from "../src/lib/unread";
import { FakeConnector } from "./fixtures/fakeConnector";
import { agents, fixtureNow, fixtureSessions, pushedArtifacts } from "./fixtures/canonical";
import type { Artifact, Session } from "../src/types";

const AGENT = "coral";
const RUNTIME = "aerie-main";
const SESSION = "sess-main";
const SCOPE = readKey(AGENT, RUNTIME, SESSION);
const META: Artifact = {
  ...pushedArtifacts.html,
  html: undefined,
  revision: "rev-1",
  url: `/api/sessions/${SESSION}/artifacts/${pushedArtifacts.html.id}?agent=${AGENT}&rev=rev-1`,
};
const FULL: Artifact = { ...pushedArtifacts.html, revision: "rev-1", html: "<h1>Alert mix rendered</h1>" };

/** A connector shaped like production: the detail carries artifact metadata, the bundle carries HTML. */
class DeferredArtifacts extends FakeConnector {
  async getSession(...args: Parameters<FakeConnector["getSession"]>) {
    const session = await super.getSession(...args);
    if (session.id !== SESSION) return session;
    return { ...session, artifacts: [META, ...session.artifacts.filter((artifact) => artifact.id !== META.id)] };
  }

  async getArtifacts() {
    return [FULL];
  }
}

const seed = (openTab: boolean, sessions = fixtureSessions) => {
  writeFleetCache({ agents, sessions, expanded: [AGENT] }, "avery");
  window.localStorage.setItem(
    "aviary.user.avery.selection",
    JSON.stringify({ agentId: AGENT, runtimeId: RUNTIME, sessionId: SESSION }),
  );
  if (openTab) {
    writeContentStore(
      {
        open: true,
        sessions: {
          [SCOPE]: {
            tabs: [{ id: `artifact:${META.id}`, title: META.title, kind: "html" }],
            activeId: `artifact:${META.id}`,
            closed: [],
          },
        },
      },
      "avery",
    );
  }
};

describe("artifacts survive a reload", () => {
  it("restores the open artifact tab and renders the document fetched after the detail", async () => {
    seed(true);
    render(<App connector={new DeferredArtifacts()} now={fixtureNow} timing={{ prefetchDelayMs: 0 }} />);
    await screen.findByTestId("content-panel");
    const tab = await screen.findByRole("tab", { name: /Alert mix, last 7 days/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    await waitFor(() =>
      expect(within(screen.getByRole("tabpanel")).getByTitle(/Alert mix/)).toHaveAttribute(
        "srcdoc",
        expect.stringContaining("Alert mix rendered"),
      ),
    );
  });

  it("keeps the session's artifacts listed on the home tab for reopening", async () => {
    seed(false);
    render(<App connector={new DeferredArtifacts()} now={fixtureNow} timing={{ prefetchDelayMs: 0 }} />);
    await screen.findByTestId("session-detail");
    await userEvent.click(await screen.findByTestId("content-toggle"));
    await screen.findByTestId("content-panel");
    // the home tab is the landing tab; its files section lists what the agent produced
    expect(await screen.findByRole("button", { name: /open Alert mix, last 7 days/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /open Alert mix, last 7 days/ }));
    const tab = await screen.findByRole("tab", { name: /Alert mix, last 7 days/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
  });
});

/** Same shape as production, but the live transcript can flicker: a cold or restarting plugin reads
 * back the session with no artifacts for a moment before its artifact list returns. */
class FlickerArtifacts extends FakeConnector {
  empty = true;
  sessionReads = 0;

  async getSession(...args: Parameters<FakeConnector["getSession"]>) {
    this.sessionReads += 1;
    const session = await super.getSession(...args);
    if (session.id !== SESSION) return session;
    return { ...session, artifacts: this.empty ? [] : [META, ...session.artifacts.filter((a) => a.id !== META.id)] };
  }

  async getArtifacts() {
    return this.empty ? [] : [FULL];
  }
}

const runningSessions = (): Record<string, Session[]> => ({
  ...fixtureSessions,
  [`${AGENT}/${RUNTIME}`]: (fixtureSessions[`${AGENT}/${RUNTIME}`] ?? []).map((session) =>
    session.id === SESSION ? { ...session, status: "running" } : session,
  ),
});

describe("artifacts survive a transient empty detail", () => {
  it("keeps the saved tab descriptors and restores the tab when the artifact list returns", async () => {
    seed(true, runningSessions());
    const connector = new FlickerArtifacts(agents, runningSessions());
    render(<App connector={connector} now={fixtureNow} timing={{ prefetchDelayMs: 0, pollMs: 20 }} />);
    await screen.findByTestId("session-detail");
    // let the live poll land with no artifacts
    await waitFor(() => expect(connector.sessionReads).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(readContentStore("avery").sessions[SCOPE]?.tabs).toEqual([
      { id: `artifact:${META.id}`, title: META.title, kind: "html" },
    ]);
    connector.empty = false;
    const tab = await screen.findByRole("tab", { name: /Alert mix, last 7 days/ });
    await waitFor(() => expect(tab).toHaveAttribute("aria-selected", "true"));
    expect(readContentStore("avery").sessions[SCOPE]?.tabs).toEqual([
      { id: `artifact:${META.id}`, title: META.title, kind: "html" },
    ]);
  });

  it("keeps the cached artifacts listed in the home files and files pill while a poll is empty", async () => {
    seed(false, runningSessions());
    writeTranscriptCache(
      {
        [SCOPE]: {
          ...fixtureSessions[`${AGENT}/${RUNTIME}`].find((session) => session.id === SESSION)!,
          artifacts: [META],
        },
      },
      "avery",
    );
    const connector = new FlickerArtifacts(agents, runningSessions());
    render(<App connector={connector} now={fixtureNow} timing={{ prefetchDelayMs: 0, pollMs: 20 }} />);
    await screen.findByTestId("session-detail");
    await waitFor(() => expect(connector.sessionReads).toBeGreaterThan(1));
    await new Promise((resolve) => setTimeout(resolve, 50));
    // the home tab still lists the artifact for reopening
    await userEvent.click(await screen.findByTestId("content-toggle"));
    expect(await screen.findByRole("button", { name: /open Alert mix, last 7 days/ })).toBeInTheDocument();
    // and the in-chat files pill still has it
    expect(screen.getByTestId("work-files-toggle")).toBeInTheDocument();
  });
});

it("keeps the tab the reader chose after the saved selection was restored", async () => {
  const secondMeta: Artifact = {
    id: "a-2",
    kind: "html",
    title: "Second report",
    revision: "rev-2",
    url: `/api/sessions/${SESSION}/artifacts/a-2?agent=${AGENT}&rev=rev-2`,
  };
  const secondFull: Artifact = { ...secondMeta, html: "<h1>Second report rendered</h1>" };
  class TwoArtifacts extends FakeConnector {
    async getSession(...args: Parameters<FakeConnector["getSession"]>) {
      const session = await super.getSession(...args);
      if (session.id !== SESSION) return session;
      return { ...session, artifacts: [META, secondMeta] };
    }
    async getArtifacts() {
      return [FULL, secondFull];
    }
  }
  const opening = runningSessions();
  writeFleetCache({ agents, sessions: opening, expanded: [AGENT] }, "avery");
  window.localStorage.setItem(
    "aviary.user.avery.selection",
    JSON.stringify({ agentId: AGENT, runtimeId: RUNTIME, sessionId: SESSION }),
  );
  writeContentStore(
    {
      open: true,
      sessions: {
        [SCOPE]: {
          tabs: [
            { id: `artifact:${META.id}`, title: META.title, kind: "html" },
            { id: "artifact:a-2", title: secondMeta.title, kind: "html" },
          ],
          activeId: "artifact:a-2",
          closed: [],
        },
      },
    },
    "avery",
  );
  render(<App connector={new TwoArtifacts(agents, opening)} now={fixtureNow} timing={{ prefetchDelayMs: 0, pollMs: 20 }} />);
  await screen.findByTestId("content-panel");
  await waitFor(() =>
    expect(screen.getByRole("tab", { name: /Second report/ })).toHaveAttribute("aria-selected", "true"),
  );
  // the reader chooses the other tab; later polls keep their choice
  await userEvent.click(screen.getByRole("tab", { name: /Alert mix, last 7 days/ }));
  await new Promise((resolve) => setTimeout(resolve, 120));
  expect(screen.getByRole("tab", { name: /Alert mix, last 7 days/ })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("tab", { name: /Second report/ })).toHaveAttribute("aria-selected", "false");
  expect(readContentStore("avery").sessions[SCOPE]?.activeId).toBe(`artifact:${META.id}`);
});
