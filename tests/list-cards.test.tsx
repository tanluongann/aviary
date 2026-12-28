// One list is one card: settings sections, the agent dossier and the content home all render their
// lists in the shared bordered card, with a single rule between items.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { AgentPage } from "../src/components/AgentPage";
import { ContentHome } from "../src/components/ContentHome";
import { Settings } from "../src/components/Settings";
import type { Agent, Me, TaskProgress } from "../src/types";
import { agents, fixtureNow, fixtureSessions } from "./fixtures/canonical";

afterEach(() => {
  vi.unstubAllGlobals();
});

const coral = agents.find((agent) => agent.id === "coral")!;
const coralSession = fixtureSessions["coral/aerie-main"].find((session) => session.id === "sess-main")!;

describe("list cards across the window", () => {
  it("has one bordered card with item separators as the shared list rule", () => {
    const css = readFileSync(join(__dirname, "..", "src", "styles.css"), "utf8");
    expect(css).toMatch(/\.list-card\s*\{[^}]*border: 1px solid var\(--border\);[^}]*border-radius: var\(--radius-md\);/);
    expect(css).toMatch(/\.list-card > \* \+ \* \{ border-top: 1px solid var\(--border\); \}/);
  });

  it("puts the agent's properties, schedules and sessions in list cards", () => {
    const agent: Agent = {
      ...coral,
      tags: [],
      runtimes: [
        {
          ...coral.runtimes[0],
          schedules: [
            {
              id: "dream",
              title: "dreaming",
              cadence: "daily 04:00 · Asia/Shanghai",
              nextAt: new Date(fixtureNow.getTime() + 3_600_000).toISOString(),
              sessionId: "sess-main",
            },
          ],
        },
      ],
    };
    const { container } = render(
      <AgentPage agent={agent} agents={agents} sessions={fixtureSessions} now={fixtureNow} onOpenSession={vi.fn()} onBack={vi.fn()} />,
    );
    expect(container.querySelector(".agent-harnesses.list-card")).not.toBeNull();
    expect(container.querySelector(".agent-models.list-card")).not.toBeNull();
    expect(container.querySelector(".agent-schedules.list-card")).not.toBeNull();
    expect(container.querySelector(".agent-session-list.list-card")).not.toBeNull();
    expect(container.querySelector(".agent-tags-card")).not.toBeNull();
  });

  it("puts settings rows and agent visibility in list cards", async () => {
    const me: Me = {
      user: { id: "avery", name: "Avery Quinn", email: "avery@example.com", role: "admin" },
      preferences: {},
      auth: "oidc",
      passkeys: true,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url === "/api/me/devices") {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              devices: [{ id: "dev_1", name: "Pixel 9", platform: "android", createdAt: "2026-12-22T10:00:00.000Z" }],
            }),
          };
        }
        if (url === "/api/speech/voices") {
          return { ok: true, status: 200, json: async () => ({ enabled: false, voices: [] }) };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }) as unknown as typeof fetch,
    );
    const { container } = render(
      <Settings
        me={me}
        agents={[{ id: "fennel", name: "Fennel", runtimes: [] }]}
        schemeChoice={null}
        onScheme={vi.fn()}
        typeScale="md"
        onTypeScale={vi.fn()}
        accentHue={undefined}
        onAccentHue={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    const appearance = container.querySelector('section[aria-label="appearance"]')!;
    const voice = container.querySelector('section[aria-label="voice"]')!;
    expect(appearance.querySelectorAll(".list-card > .settings-row")).toHaveLength(3);
    expect(voice.querySelectorAll(".list-card > .settings-row")).toHaveLength(2);
    expect(container.querySelector(".settings-agent-list.list-card")).not.toBeNull();
    await waitFor(() => expect(container.querySelector(".settings-device-list.list-card")).not.toBeNull());
    expect(screen.getByText("Pixel 9")).toBeInTheDocument();
  });

  it("puts content home facts, files and tasks in list cards", () => {
    const progress: TaskProgress[] = [
      {
        id: "render",
        label: "Rendering the report",
        percent: 40,
        state: "active",
        at: fixtureNow.toISOString(),
        updatedAt: fixtureNow.toISOString(),
      },
    ];
    const { container } = render(
      <ContentHome
        agent={coral}
        session={coralSession}
        runtime={coral.runtimes[0]}
        now={fixtureNow}
        progress={progress}
        artifacts={[{ id: "a1", kind: "html", title: "Fleet report" }]}
        onOpenArtifact={vi.fn()}
        onOpenAgent={vi.fn()}
      />,
    );
    expect(container.querySelector(".content-home-facts.list-card")).not.toBeNull();
    expect(container.querySelector(".content-home-files ul.list-card")).not.toBeNull();
    expect(container.querySelector(".content-home-tasks .progress-stack ul.list-card")).not.toBeNull();
    expect(container.querySelectorAll(".content-home-facts .fact-row").length).toBeGreaterThan(2);
  });
});
