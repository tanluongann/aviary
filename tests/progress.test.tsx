import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Artifact, TaskProgress } from "../src/types";
import { progressView } from "../src/lib/progress";
import { ProgressStack } from "../src/components/ProgressStack";
import { Items } from "../src/components/Items";
import { WorkSummary } from "../src/components/WorkSummary";

const NOW = new Date("2026-12-09T14:00:00+08:00");
const task = (over: Partial<TaskProgress> = {}): TaskProgress => ({
  id: "render",
  label: "Rendering the video",
  state: "active",
  percent: 40,
  etaSeconds: 120,
  at: new Date(NOW.getTime() - 30_000).toISOString(),
  updatedAt: new Date(NOW.getTime() - 30_000).toISOString(),
  ...over,
});

describe("task progress", () => {
  it("uses the agent's percent and counts the ETA down", () => {
    const view = progressView(task(), NOW);
    expect(view.percent).toBe(40);
    expect(view.note).toContain("40%");
    expect(view.note).toContain("~2m left");
    expect(view.tone).toBe("is-active");
  });

  it("fills from the ETA when there is no percent, capped below completion", () => {
    const view = progressView(task({ percent: undefined, etaSeconds: 100, updatedAt: new Date(NOW.getTime() - 50_000).toISOString() }), NOW);
    expect(view.percent).toBe(48);
    expect(view.note).toContain("~50s left");
  });

  it("says so when the estimate has passed, without claiming completion", () => {
    const view = progressView(task({ percent: 80, etaSeconds: 60, updatedAt: new Date(NOW.getTime() - 120_000).toISOString() }), NOW);
    expect(view.percent).toBe(80);
    expect(view.note).toBe("taking longer than expected");
    expect(view.tone).toBe("is-overdue");
  });

  it("marks a task the agent has gone quiet on", () => {
    const view = progressView(task({ etaSeconds: 10, updatedAt: new Date(NOW.getTime() - 120_000).toISOString() }), NOW);
    expect(view.note).toBe("no update");
    expect(view.tone).toBe("is-stale");
  });

  it("shows a failed task as failed", () => {
    expect(progressView(task({ state: "failed" }), NOW)).toMatchObject({ note: "failed", tone: "is-failed" });
  });
});

describe("ProgressStack", () => {
  it("renders one row per task, hides done tasks and exposes each bar", () => {
    render(
      <ProgressStack
        tasks={[
          task({ id: "render", label: "Rendering the video", percent: 40 }),
          task({ id: "thumb", label: "Making the thumbnail", percent: 70 }),
          task({ id: "old", label: "Old task", state: "done" }),
        ]}
      />,
    );
    expect(screen.getByTestId("progress-stack")).toBeInTheDocument();
    expect(screen.getByTestId("progress-render")).toHaveTextContent("Rendering the video");
    expect(screen.getByTestId("progress-thumb")).toHaveTextContent("Making the thumbnail");
    expect(screen.queryByTestId("progress-old")).toBeNull();
    expect(screen.getByRole("progressbar", { name: "Rendering the video" })).toHaveAttribute("aria-valuenow", "40");
  });

  it("is not an agent bubble in the transcript", () => {
    render(<Items items={[]} progress={[task({ label: "Rendering the video", percent: 40 })]} agent={{ id: "willow", name: "Willow" }} />);
    expect(screen.queryByTestId("progress-bubble")).toBeNull();
  });

  it("puts open tasks before finished ones when the list is expanded", () => {
    render(
      <ProgressStack
        all
        tasks={[
          task({ id: "done-1", label: "Finished one", state: "done" }),
          task({ id: "done-2", label: "Finished two", state: "done" }),
          task({ id: "failed-1", label: "Failed one", state: "failed" }),
          task({ id: "active-1", label: "Active one", state: "active", percent: 20 }),
          task({ id: "active-2", label: "Active two", state: "active", percent: 60 }),
        ]}
      />,
    );
    const rows = [...document.querySelectorAll(".progress-label")].map((el) => el.textContent);
    expect(rows.slice(0, 3)).toEqual(["Active one", "Active two", "Failed one"]);
  });

  it("does not render when there is nothing live", () => {
    const { container } = render(<ProgressStack tasks={[task({ state: "done" })]} />);
    expect(container.querySelector(".progress-stack")).toBeNull();
  });
});

describe("WorkSummary", () => {
  const active = task({ id: "render", label: "Rendering the video", percent: 40 });
  const failed = task({ id: "bad", label: "Failed task", state: "failed" });
  const done = task({ id: "done", label: "Done task", state: "done", percent: 100 });

  it("puts progress, finished and failed in one pill and expands to every task", async () => {
    render(<WorkSummary tasks={[active, failed, done]} now={NOW} />);
    const pill = screen.getByTestId("work-progress-toggle");
    expect(pill).toHaveAccessibleName(/1 in progress, 1 finished, 1 failed/);
    expect(pill).toHaveTextContent("In progress");
    expect(pill).toHaveTextContent("Finished");
    expect(pill).toHaveTextContent("Failed");
    expect(pill.querySelector(".progress-ring")).toBeTruthy();

    await userEvent.click(pill);
    const panel = screen.getByTestId("work-tasks");
    expect(panel).toHaveTextContent("Rendering the video");
    expect(panel).toHaveTextContent("Failed task");
    expect(panel).toHaveTextContent("Done task");
    expect(screen.getByRole("progressbar", { name: "Rendering the video" })).toHaveAttribute("aria-valuenow", "40");
    expect(screen.getByRole("progressbar", { name: "Done task" })).toHaveAttribute("aria-valuenow", "100");
  });

  it("keeps files in their own pill and expands to file bullets", async () => {
    const onOpenArtifact = vi.fn();
    const artifact: Artifact = { id: "a-1", kind: "html", title: "Fleet report", html: "<p>ok</p>" };
    render(<WorkSummary artifacts={[artifact]} onOpenArtifact={onOpenArtifact} now={NOW} />);
    const pill = screen.getByTestId("work-files-toggle");
    expect(pill).toHaveTextContent("Files");
    expect(pill).toHaveTextContent("1");
    expect(screen.queryByTestId("artifact-link-a-1")).toBeNull();

    await userEvent.click(pill);
    const file = screen.getByTestId("artifact-link-a-1");
    expect(file).toHaveTextContent("Fleet report");
    expect(file.querySelector(".work-file-bullet")).toBeTruthy();
    await userEvent.click(file);
    expect(onOpenArtifact).toHaveBeenCalledWith(artifact);
  });

  it("renders nothing with no tasks and no files", () => {
    const { container } = render(<WorkSummary tasks={[]} artifacts={[]} now={NOW} />);
    expect(container.querySelector("[data-testid=work-summary]")).toBeNull();
  });
});
