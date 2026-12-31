// Notes to self: the user's own session-shaped threads under their avatar. They render through the
// standard writable `aviary` session surface — transcript, composer with voice/files, and the right
// content panel with a note home for settings — while staying private, owner-scoped and outside the fleet.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { App } from "../src/App";
import { writePrivacyMode, writeVoiceMode } from "../src/lib/prefs";
import { FakeConnector } from "./fixtures/fakeConnector";
import { fixtureNow } from "./fixtures/canonical";
import { setViewport } from "./setup";
import { resetSpeechForTests, stopSpeech } from "../src/lib/speech";
import type { DesktopSpeechEvent } from "../src/lib/desktop";
import type { Attachment, Connector, Note, NoteItem } from "../src/types";

const NOW = fixtureNow;
const at = (min = 60) => new Date(NOW.getTime() - min * 60_000).toISOString();

const noteItem = (id: string, text: string, extra: Partial<NoteItem> = {}): NoteItem => ({
  id,
  role: "user",
  text,
  at: at(),
  ...extra,
});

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

const renderApp = (connector: Connector = new FakeConnector()) => render(<App connector={connector} now={NOW} />);

/** Wait for the notes group to exist, then open it from the user's row in the tree. */
async function openNotesGroup() {
  await screen.findByTestId("new-note");
  await userEvent.click(screen.getByTestId("rail-self-btn"));
  return screen.findByTestId("rail-notes");
}

const useObjectUrls = () => {
  for (const name of ["createObjectURL", "revokeObjectURL"] as const) {
    if (typeof (URL as unknown as Record<string, unknown>)[name] === "function") {
      vi.spyOn(URL, name).mockImplementation(
        (name === "createObjectURL" ? (() => "blob:note-test") : (() => undefined)) as never,
      );
    } else {
      Object.defineProperty(URL, name, {
        configurable: true,
        value: name === "createObjectURL" ? vi.fn(() => "blob:note-test") : vi.fn(),
      });
    }
  }
};

/** The fakes the voice tests use: a tiny MediaRecorder and Web Speech recognizer. */
class FakeRecorder {
  static isTypeSupported = () => true;
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  onerror: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    if (this.state === "inactive") return;
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob([new Uint8Array([1, 2, 3])], { type: this.mimeType }) });
    this.onstop?.();
  }
}

interface FakeResult {
  isFinal: boolean;
  [index: number]: { transcript: string };
}

class FakeSpeech {
  static instances: FakeSpeech[] = [];
  continuous = false;
  interimResults = false;
  lang = "";
  onresult: ((event: { resultIndex: number; results: FakeResult[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start() {
    FakeSpeech.instances.push(this);
  }
  stop() {
    this.onend?.();
  }
  abort() {
    this.onend?.();
  }
  say(text: string, final = true) {
    const result = [{ transcript: text }] as unknown as FakeResult;
    result.isFinal = final;
    this.onresult?.({ resultIndex: 0, results: [result] });
  }
}

const installVoice = () => {
  FakeSpeech.instances = [];
  useObjectUrls();
  vi.stubGlobal("MediaRecorder", FakeRecorder);
  vi.stubGlobal("SpeechRecognition", FakeSpeech);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [{ stop: vi.fn() }] })) },
  });
};

const holdMic = async () => {
  fireEvent.click(screen.getByTestId("composer-mic"));
  await screen.findByRole("group", { name: "voice message" });
};
const releaseMic = async () => {
  fireEvent.click(screen.getByTestId("composer-mic"));
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("notes to self", () => {
  it("lists notes under the user avatar and opens one as a standard aviary session", async () => {
    const connector = new FakeConnector();
    seedNote(connector, {
      id: "note_ideas",
      title: "Ideas",
      items: [noteItem("entry_1", "Ask Robin about the rollout window")],
    });
    renderApp(connector);
    await screen.findByTestId("new-note");
    expect(screen.getByTestId("rail-self-btn")).toHaveAccessibleName("Avery Quinn — notes to self");
    expect(screen.getByTestId("rail-self-btn").closest(".rail-list")).toBeTruthy();
    expect(screen.getByTestId("rail-user").closest(".rail-foot")).toBeTruthy();

    const panel = await openNotesGroup();
    const row = within(panel).getByTestId("session-note_ideas");
    expect(row).toHaveClass("row", "session-row");
    expect(row.closest(".session-row-line")).toBeTruthy();
    expect(row).toHaveTextContent("Ideas");
    expect(row).toHaveTextContent("Ask Robin about the rollout window");
    await userEvent.click(row);

    const detail = await screen.findByTestId("session-detail");
    expect(detail).toHaveClass("note-detail");
    expect(within(detail).getByTestId("session-agent")).toHaveTextContent("notes to self");
    expect(within(detail).getByTestId("session-agent")).toHaveTextContent("Avery Quinn");
    expect(within(detail).getByText("Ideas")).toBeInTheDocument();
    expect(within(detail).getByTestId("source-aviary")).toBeInTheDocument();
    expect(within(detail).getByTestId("session-meta")).toHaveTextContent("1 entry");
    expect(within(detail).getByTestId("session-meta")).toHaveTextContent("only you can see this");
    expect(within(detail).queryByTestId("session-status")).toBeNull();
    const line = detail.querySelector(".item-user");
    expect(line).toHaveTextContent("Ask Robin about the rollout window");
    expect(line?.querySelector(".avatar")).toHaveAttribute("data-testid", "avatar-avery");
    await waitFor(() => expect(window.location.search).toBe("?note=note_ideas"));
    expect(window.localStorage.getItem("aviary.user.avery.notes")).toContain("note_ideas");
  });

  it("creates a note and sends text through the standard session composer", async () => {
    const connector = new FakeConnector();
    renderApp(connector);
    await screen.findByTestId("new-note");
    await userEvent.click(screen.getByTestId("new-note"));

    const detail = await screen.findByTestId("session-detail");
    const input = screen.getByLabelText("message");
    expect(input).toHaveAttribute("placeholder", "write a note…");
    expect(input).toHaveFocus();
    expect(connector.notes).toHaveLength(1);

    await userEvent.type(input, "First line{Shift>}{Enter}{/Shift}Second line");
    expect(input).toHaveValue("First line\nSecond line");
    await userEvent.keyboard("{Enter}");

    await waitFor(() => expect(connector.notes[0].items).toHaveLength(1));
    expect(connector.notes[0].items[0].text).toBe("First line\nSecond line");
    expect(connector.notes[0].title).toBe("First line");
    expect(detail.textContent).toContain("First line");
    expect(detail.textContent).toContain("Second line");
    expect(within(detail).getByTestId("session-meta")).toHaveTextContent("1 entry");
    expect(within(detail).queryByTestId("session-status")).toBeNull();
    expect(input).toHaveValue("");
    expect(screen.getByTestId("session-note_1")).toHaveTextContent("First line");
  });

  it("shows a failed note start and recovers on the next + press", async () => {
    const connector = new FakeConnector();
    renderApp(connector);
    await screen.findByTestId("new-note");
    connector.noteError = "signal timed out";
    await userEvent.click(screen.getByTestId("new-note"));
    expect(await screen.findByText("could not start a note — signal timed out")).toBeInTheDocument();
    expect(connector.notes).toHaveLength(0);
    connector.noteError = undefined;
    await userEvent.click(screen.getByTestId("new-note"));
    const detail = await screen.findByTestId("session-detail");
    expect(detail).toHaveClass("note-detail");
    expect(connector.notes).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText("could not start a note — signal timed out")).toBeNull());
  });

  it("renders note entries as safe Markdown and marks a refused line undelivered with resend", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Safe", items: [] });
    renderApp(connector);
    await openNotesGroup();
    await userEvent.click(await screen.findByTestId("session-note_1"));
    await screen.findByTestId("session-detail");

    connector.noteError = "disk full";
    await userEvent.type(screen.getByLabelText("message"), "**bold** <img src=x onerror=alert(1)>");
    await userEvent.keyboard("{Enter}");
    expect(await screen.findByText("not delivered")).toBeInTheDocument();
    expect(connector.notes[0].items).toHaveLength(0);
    const bubble = document.querySelector(".item-user .bubble");
    expect(bubble?.querySelector("strong")).toHaveTextContent("bold");
    expect(bubble?.querySelector("img")).toBeNull();
    expect(bubble?.textContent).toContain("<img src=x onerror=alert(1)>");

    connector.noteError = undefined;
    await userEvent.click(screen.getByRole("button", { name: "send the message again" }));
    await waitFor(() => expect(connector.notes[0].items).toHaveLength(1));
    await waitFor(() => expect(screen.queryByText("not delivered")).toBeNull());
    expect(connector.notes[0].items[0].text).toBe("**bold** <img src=x onerror=alert(1)>");
  });

  it("attaches files to a note and turns an HTML file into a note artifact", async () => {
    const connector = new FakeConnector();
    renderApp(connector);
    await screen.findByTestId("new-note");
    await userEvent.click(screen.getByTestId("new-note"));
    await screen.findByTestId("session-detail");

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    fireEvent.change(input, {
      target: { files: [new File(["<h1>Report</h1>"], "report.html", { type: "text/html" })] },
    });
    expect(await screen.findByText("report.html")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "send" }));

    await waitFor(() => expect(connector.notes[0].items).toHaveLength(1));
    expect(connector.notes[0].items[0].attachments?.[0]).toMatchObject({
      kind: "file",
      title: "report.html",
      mime: "text/html",
    });
    expect(connector.notes[0].artifacts?.[0]).toMatchObject({ kind: "html", title: "report.html" });
    expect(connector.notes[0].title).toBe("report.html");

    await userEvent.click(screen.getByTestId("content-toggle"));
    const home = await screen.findByTestId("content-home");
    const artifact = await within(home).findByTestId(/^note-artifact-/);
    expect(artifact).toHaveTextContent("report.html");
  });

  it("keeps an unsent draft per note across switches", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "One", updatedAt: at(1) });
    seedNote(connector, { id: "note_2", title: "Two", updatedAt: at(2) });
    renderApp(connector);
    const panel = await openNotesGroup();
    await userEvent.click(within(panel).getByTestId("session-note_1"));
    await screen.findByTestId("session-detail");
    await userEvent.type(screen.getByLabelText("message"), "half written");
    await userEvent.click(within(panel).getByTestId("session-note_2"));
    await waitFor(() => expect(screen.getByLabelText("message")).toHaveValue(""));
    await userEvent.click(within(panel).getByTestId("session-note_1"));
    await waitFor(() => expect(screen.getByLabelText("message")).toHaveValue("half written"));
  });

  it("opens the right content panel with the note home: rename, tags, colour, artifacts and delete", async () => {
    const connector = new FakeConnector();
    seedNote(connector, {
      id: "note_1",
      title: "Groceries",
      items: [noteItem("entry_1", "Groceries")],
      tags: ["home"],
    });
    renderApp(connector);
    await openNotesGroup();
    await userEvent.click(await screen.findByTestId("session-note_1"));
    await screen.findByTestId("session-detail");
    await userEvent.click(screen.getByTestId("content-toggle"));
    const home = await screen.findByTestId("content-home");
    expect(home).toHaveTextContent("notes to self");
    expect(within(home).getByTestId("note-tag-list")).toHaveTextContent("home");
    const facts = home.querySelector(".content-home-facts")!;
    expect(facts.querySelectorAll(".fact-group")).toHaveLength(2);
    expect(facts).toHaveTextContent("entries");
    expect(facts).toHaveTextContent("active");
    expect(facts).toHaveTextContent("aviary · private");

    // rename in place; the session header and the rail row agree
    await userEvent.click(within(home).getByTestId("note-title"));
    const editor = within(home).getByTestId("note-title-input");
    await userEvent.clear(editor);
    await userEvent.type(editor, "Errands{Enter}");
    await waitFor(() => expect(connector.notes[0].title).toBe("Errands"));
    expect(await within(home).findByTestId("note-title")).toHaveTextContent("Errands");
    expect(screen.getByTestId("session-note_1")).toHaveTextContent("Errands");
    expect(within(screen.getByTestId("session-detail")).getByText("Errands")).toBeInTheDocument();

    // editable tags
    await userEvent.click(within(home).getByTestId("note-add-tag"));
    await userEvent.type(within(home).getByTestId("note-tag-input"), "work{Enter}");
    await waitFor(() => expect(connector.notes[0].tags).toEqual(["home", "work"]));
    expect(within(home).getByTestId("note-tag-list")).toHaveTextContent("work");
    await userEvent.click(within(home).getByTestId("note-remove-tag-home"));
    await waitFor(() => expect(connector.notes[0].tags).toEqual(["work"]));

    // conversation colour, stored under the note's own scope
    await userEvent.click(within(home).getByTestId("colour-trigger"));
    await userEvent.click(within(home).getByTestId("swatch-90"));
    await waitFor(() => expect(within(home).getByTestId("swatch-90")).toHaveAttribute("aria-pressed", "true"));
    expect(window.localStorage.getItem("aviary.user.avery.chat.s.note:notes|note_1")).toBe("90");
    expect(document.querySelector(".right")).toHaveStyle({ "--chat-hue": "90" });

    // delete with confirmation; the pane falls back to the conversation
    await userEvent.click(within(home).getByTestId("note-delete"));
    await userEvent.click(await screen.findByTestId("note-delete-confirm"));
    await waitFor(() => expect(connector.notes).toHaveLength(0));
    await waitFor(() => expect(screen.queryByTestId("note-delete")).toBeNull());
    await waitFor(() => expect(screen.getByTestId("session-detail")).not.toHaveClass("note-detail"));
    await waitFor(() => expect(window.location.search).not.toContain("note="));
  });

  it("deep-links a note's panel tab, falls back on a dead id, and restores the last note on a bare launch", async () => {
    const connector = new FakeConnector();
    seedNote(connector, {
      id: "note_1",
      title: "Deep link",
      items: [
        noteItem("entry_1", "Found by URL", {
          attachments: [
            {
              id: "att_html",
              kind: "file",
              url: "/api/notes/note_1/attachments/att_html",
              mime: "text/html",
              title: "report.html",
              artifact: "att_html",
            },
          ],
        }),
      ],
      artifacts: [{ id: "att_html", kind: "html", title: "report.html", html: "<p>inside</p>", url: "/api/notes/note_1/artifacts/att_html" }],
    });

    // a dead id is replaced by the remembered conversation, never pinned
    window.history.replaceState(null, "", "/?note=note_missing");
    const dead = renderApp(connector);
    expect(await screen.findByTestId("session-detail")).not.toHaveClass("note-detail");
    await waitFor(() => expect(window.location.search).not.toContain("note="));
    dead.unmount();

    // the note with its right panel and artifact tab from the URL
    window.history.replaceState(null, "", "/?note=note_1&panel=1&tab=artifact:att_html");
    const linked = renderApp(connector);
    await waitFor(() => expect(screen.getByTestId("session-detail")).toHaveClass("note-detail"));
    const detail = screen.getByTestId("session-detail");
    expect(detail.textContent).toContain("Found by URL");
    const panel = await screen.findByTestId("content-panel");
    expect(await within(panel).findByTestId("content-tab-artifact:att_html")).toBeInTheDocument();
    expect(panel.querySelector('iframe[title="report.html"]')).not.toBeNull();
    await waitFor(() => expect(window.location.search).toContain("note=note_1"));
    await waitFor(() => expect(window.location.search).toContain("panel=1"));
    linked.unmount();

    // a bare launch reopens the note and its open panel on the tab that was showing
    window.history.replaceState(null, "", "/");
    renderApp(connector);
    await waitFor(() => expect(screen.getByTestId("session-detail")).toHaveClass("note-detail"));
    const restoredPanel = await screen.findByTestId("content-panel");
    expect(await within(restoredPanel).findByTestId("content-tab-artifact:att_html")).toBeInTheDocument();
    await userEvent.click(within(restoredPanel).getByTestId("content-tab-home"));
    expect(await screen.findByTestId("content-home")).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toContain("note=note_1"));
  });

  it("works with no agents and hides the notes group on a bridge without the routes", async () => {
    const solo = new FakeConnector([], {});
    seedNote(solo, {
      id: "note_1",
      title: "Solo",
      items: [noteItem("entry_1", "No agents here")],
    });
    const first = renderApp(solo);
    await screen.findByTestId("new-note");
    expect(screen.queryByTestId("session-detail")).toBeNull();
    await userEvent.click(screen.getByTestId("rail-self-btn"));
    await userEvent.click(await screen.findByTestId("session-note_1"));
    expect(await screen.findByTestId("session-detail")).toHaveTextContent("No agents here");
    await waitFor(() => expect(window.location.search).toBe("?note=note_1"));
    first.unmount();

    // a bridge without the self-session routes keeps the account-only user block
    window.history.replaceState(null, "", "/");
    const old = new FakeConnector();
    let asked = false;
    old.listSelfSessions = async () => {
      asked = true;
      throw Object.assign(new Error("no such endpoint"), { status: 404 });
    };
    renderApp(old);
    await screen.findByTestId("agent-fennel");
    await waitFor(() => expect(asked).toBe(true));
    await waitFor(() => expect(screen.getByTestId("rail-user")).toHaveAccessibleName("your account"));
    expect(screen.queryByTestId("new-note")).toBeNull();
    expect(screen.queryByTestId("rail-self-btn")).toBeNull();
    await userEvent.click(screen.getByTestId("rail-user"));
    expect(await screen.findByTestId("settings")).toBeInTheDocument();
  });

  it("opens a note on a phone and returns to the tree, and opens a phone deep link on the note", async () => {
    setViewport("narrow");
    const connector = new FakeConnector();
    seedNote(connector, {
      id: "note_1",
      title: "Phone note",
      items: [noteItem("entry_1", "Read on the phone")],
    });
    const first = renderApp(connector);
    const rail = await screen.findByRole("navigation", { name: "agents" });
    await within(rail).findByTestId("new-note");
    await userEvent.click(within(rail).getByTestId("rail-self-btn"));
    await userEvent.click(await screen.findByTestId("session-note_1"));
    expect(await screen.findByTestId("session-detail")).toBeVisible();
    expect(screen.getByTestId("mbar-back")).toBeInTheDocument();
    await waitFor(() => expect(window.location.search).toBe("?note=note_1"));
    await userEvent.click(screen.getByTestId("mbar-back"));
    await waitFor(() => expect(screen.getByRole("heading", { name: "agents" })).toBeVisible());
    await waitFor(() => expect(window.location.search).toContain("screen=tree"));
    first.unmount();

    window.history.replaceState(null, "", "/?note=note_1");
    renderApp(connector);
    await waitFor(() => expect(screen.getByTestId("session-detail")).toHaveClass("note-detail"));
    expect(screen.getByTestId("session-detail")).toBeVisible();
    expect(screen.getByTestId("mbar-back")).toBeInTheDocument();
  });

  it("creates and opens notes from the command palette", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_existing", title: "Existing note", items: [] });
    renderApp(connector);
    await screen.findByTestId("new-note");

    await userEvent.click(screen.getByTestId("command-open"));
    let dialog = await screen.findByRole("dialog", { name: "command palette" });
    let field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "new note");
    await userEvent.click(await within(dialog).findByRole("option", { name: /^New note/ }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "command palette" })).toBeNull());
    expect(await screen.findByTestId("session-detail")).toHaveClass("note-detail");
    expect(connector.notes).toHaveLength(2);

    await userEvent.click(screen.getByTestId("command-open"));
    dialog = await screen.findByRole("dialog", { name: "command palette" });
    field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "Existing");
    const existing = await within(dialog).findByRole("option", { name: /^Existing note/ });
    expect(existing.closest(".palette-group")).toHaveTextContent("sessions");
    await userEvent.click(existing);
    await waitFor(() =>
      expect(within(screen.getByTestId("session-detail")).getByTestId("session-agent")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("session-detail")).toHaveTextContent("Existing note");
  });

  it("keeps the double-click on the avatar as the private-mode toggle and the footer as account/settings", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Notes" });
    renderApp(connector);
    await screen.findByTestId("new-note");
    const avatar = screen.getByTestId("rail-user-avatar");
    expect(avatar.querySelector(".avatar-aura")).not.toBeNull();
    await userEvent.dblClick(avatar);
    await waitFor(() => expect(avatar.querySelector(".avatar-aura")).toBeNull());
    expect(screen.queryByTestId("rail-notes")).toBeNull();
    await userEvent.click(screen.getByTestId("rail-self-btn"));
    expect(await screen.findByTestId("rail-notes")).toBeInTheDocument();
    // the bottom avatar opens settings, never notes
    await userEvent.click(screen.getByTestId("rail-user"));
    expect(await screen.findByTestId("settings")).toBeInTheDocument();
  });

  it("hides sensitive notes in public mode and toggles sensitivity on the note header", async () => {
    const privateOne = new FakeConnector();
    seedNote(privateOne, {
      id: "note_secret",
      title: "Secret",
      items: [noteItem("entry_1", "private thought")],
      tags: ["nsfw"],
    });
    seedNote(privateOne, { id: "note_clean", title: "Clean", updatedAt: at(1) });
    writePrivacyMode("public", "avery");
    const first = renderApp(privateOne);
    const panel = await openNotesGroup();
    expect(within(panel).getByTestId("session-note_clean")).toBeInTheDocument();
    expect(within(panel).queryByTestId("session-note_secret")).toBeNull();
    await userEvent.click(screen.getByTestId("command-open"));
    const dialog = await screen.findByRole("dialog", { name: "command palette" });
    const field = within(dialog).getByRole("combobox", { name: "search and commands" });
    await userEvent.type(field, "Secret");
    expect(within(dialog).queryByRole("option", { name: /^Secret/ })).toBeNull();
    first.unmount();

    // in private mode the tagged note shows the sensitive badge and the eye writes the override
    window.history.replaceState(null, "", "/");
    window.localStorage.clear();
    const connector = new FakeConnector();
    seedNote(connector, {
      id: "note_secret",
      title: "Secret",
      items: [noteItem("entry_1", "private thought")],
      tags: ["nsfw"],
    });
    renderApp(connector);
    const privatePanel = await openNotesGroup();
    expect(await within(privatePanel).findByTestId("session-private-note_secret")).toBeInTheDocument();
    await userEvent.click(await screen.findByTestId("session-note_secret"));
    const detail = await screen.findByTestId("session-detail");
    expect(within(detail).getByTestId("session-sensitive-tag")).toHaveTextContent("nsfw");
    await userEvent.click(within(detail).getByTestId("session-sensitive-toggle"));
    await waitFor(() => expect(within(detail).queryByTestId("session-sensitive-tag")).toBeNull());
    const overrides = JSON.parse(window.localStorage.getItem("aviary.user.avery.sessionSensitivity") ?? "{}");
    expect(overrides["note:notes|note_secret"]).toBe(false);
  });

  it("pins a note into the shelf and opens and unpins it from there", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_pin", title: "Pinned note", items: [noteItem("e1", "pin me")] });
    renderApp(connector);
    const panel = await openNotesGroup();
    const pin = await within(panel).findByTestId("session-pin-note_pin");
    expect(pin).toHaveAttribute("aria-pressed", "false");
    await userEvent.click(pin);
    const shelf = await screen.findByTestId("rail-pinned");
    const pinned = within(shelf).getByTestId("pinned-session-note_pin");
    expect(pinned).toHaveTextContent("Pinned note");
    expect(pinned).toHaveTextContent("notes to self");
    expect(within(shelf).getByTestId("pinned-avatar-avery")).toBeInTheDocument();
    expect(within(panel).getByTestId("session-pin-note_pin")).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(pinned);
    expect(await screen.findByTestId("session-detail")).toHaveClass("note-detail");
    await userEvent.click(within(shelf).getByTestId("pinned-unpin-note_pin"));
    await waitFor(() => expect(screen.queryByTestId("rail-pinned")).toBeNull());
  });

  it("closes a note from the rail, keeps it behind the closed filter, and reopens it", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_open", title: "Open note", items: [noteItem("e1", "hello")], updatedAt: at(1) });
    seedNote(connector, { id: "note_done", title: "Done note", items: [noteItem("e2", "done")], updatedAt: at(5) });
    renderApp(connector);
    const panel = await openNotesGroup();
    await userEvent.click(await within(panel).findByTestId("session-close-note_done"));
    await waitFor(() => expect(connector.notes.find((note) => note.id === "note_done")?.closed).toBe(true));
    await waitFor(() => expect(within(panel).queryByTestId("session-note_done")).toBeNull());
    expect(within(panel).getByTestId("session-note_open")).toBeInTheDocument();
    const toggle = await within(panel).findByTestId("notes-closed");
    expect(toggle.closest("label")).toHaveTextContent("closed (1)");
    await userEvent.click(toggle);
    const closedRow = await within(panel).findByTestId("session-note_done");
    expect(closedRow).toHaveTextContent("closed");
    await userEvent.click(within(panel).getByTestId("session-close-note_done"));
    await waitFor(() => expect(connector.notes.find((note) => note.id === "note_done")?.closed).toBeUndefined());
    await waitFor(() => expect(within(panel).queryByTestId("notes-closed")).toBeNull());
    expect(within(panel).getByTestId("session-note_done")).toBeInTheDocument();
  });

  it("closes and reopens a note from its content home while delete stays available", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_home", title: "Home note", items: [noteItem("e1", "text")] });
    renderApp(connector);
    await openNotesGroup();
    await userEvent.click(await screen.findByTestId("session-note_home"));
    await screen.findByTestId("session-detail");
    await userEvent.click(screen.getByTestId("content-toggle"));
    const home = await screen.findByTestId("content-home");
    expect(within(home).getByTestId("note-delete")).toBeInTheDocument();
    await userEvent.click(within(home).getByTestId("session-close-toggle"));
    await waitFor(() => expect(connector.notes[0].closed).toBe(true));
    await waitFor(() => expect(within(home).getByTestId("session-close-toggle")).toHaveTextContent("unclose"));
    expect(within(home).getByTestId("note-delete")).toBeInTheDocument();
    await userEvent.click(within(home).getByTestId("session-close-toggle"));
    await waitFor(() => expect(connector.notes[0].closed).toBeUndefined());
    await waitFor(() => expect(within(home).getByTestId("session-close-toggle")).toHaveTextContent("Close"));
  });
});

describe("notes through the shared session pipeline", () => {
  const FAST = { pollMs: 30, settleMs: 60, finalReadMs: 20, clockTickMs: 1000, fleetPollMs: 30 };
  const renderTimed = (connector: Connector, timing = FAST) =>
    render(<App connector={connector} now={NOW} timing={timing} />);

  it("recovers the shelf after a transient list failure on the shared fleet poll", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Recovered", items: [noteItem("e1", "still here")] });
    const real = connector.listSelfSessions.bind(connector);
    let calls = 0;
    connector.listSelfSessions = async (since?: string) => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return real(since);
    };
    renderTimed(connector);
    await screen.findByTestId("agent-fennel");
    await userEvent.click(screen.getByTestId("rail-self-btn"));
    const rail = await screen.findByTestId("rail-notes");
    expect(await within(rail).findByTestId("session-note_1", undefined, { timeout: 2000 })).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
    expect(within(rail).queryByRole("alert")).toBeNull();
    expect(rail).not.toHaveTextContent("could not read notes");
  });

  it("retries a failed self list as soon as the network returns", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Back online", items: [noteItem("e1", "hello")] });
    const real = connector.listSelfSessions.bind(connector);
    let calls = 0;
    connector.listSelfSessions = async (since?: string) => {
      calls += 1;
      if (calls === 1) throw new TypeError("Failed to fetch");
      return real(since);
    };
    // long poll: only the online event can recover within this test
    renderTimed(connector, { ...FAST, pollMs: 60_000, fleetPollMs: 60_000 });
    await screen.findByTestId("agent-fennel");
    await waitFor(() => expect(calls).toBe(1));
    await userEvent.click(screen.getByTestId("rail-self-btn"));
    const rail = await screen.findByTestId("rail-notes");
    window.dispatchEvent(new Event("online"));
    expect(await within(rail).findByTestId("session-note_1")).toBeInTheDocument();
    expect(calls).toBeGreaterThanOrEqual(2);
  });

  it("reads a note detail through the shared retries and offers try again after a failure", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Detail", items: [noteItem("e1", "body text")] });
    const real = connector.getSelfSession.bind(connector);
    let fail = true;
    connector.getSelfSession = async (id: string) => {
      if (fail) throw Object.assign(new Error("this runtime did not answer"), { status: 503 });
      return real(id);
    };
    window.history.replaceState(null, "", "/?note=note_1");
    renderApp(connector);
    const error = await screen.findByTestId("note-error-state", undefined, { timeout: 4000 });
    expect(error).toHaveTextContent("could not read the note");
    expect(error).toHaveTextContent("this runtime did not answer");
    fail = false;
    await userEvent.click(within(error).getByRole("button", { name: "try again" }));
    expect(await screen.findByTestId("session-detail")).toHaveTextContent("body text");
  });

  it("keeps notes out of read marks while opening and sending in them", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Quiet", items: [noteItem("e1", "one line")] });
    renderApp(connector);
    await screen.findByTestId("agent-fennel");
    await userEvent.click(screen.getByTestId("rail-self-btn"));
    await userEvent.click(await screen.findByTestId("session-note_1"));
    await screen.findByTestId("session-detail");
    await userEvent.type(screen.getByLabelText("message"), "another line");
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(connector.notes[0].items).toHaveLength(2));
    const marks = JSON.parse(window.localStorage.getItem("aviary.user.avery.reads") ?? "{}");
    expect(Object.keys(marks).some((scope) => scope.startsWith("note:notes|"))).toBe(false);
    expect(await connector.getReads?.()).not.toHaveProperty("note:notes|note_1");
    // SessionDetail's self mode has no status/close chrome (it is not a harness turn).
    expect(screen.queryByTestId("session-status")).toBeNull();
    expect(screen.queryByTestId("session-close")).toBeNull();
  });

  it("paints the shelf from the browser cache before the bridge answers", async () => {
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "Cached shelf", items: [noteItem("e1", "cached")] });
    // warm the cache with one successful session, then reload with a hanging self list
    const first = renderApp(connector);
    await screen.findByTestId("agent-fennel");
    await waitFor(() => expect(window.localStorage.getItem("aviary.user.avery.fleet")).toContain("Cached shelf"));
    first.unmount();
    window.history.replaceState(null, "", "/");
    connector.listSelfSessions = () => new Promise(() => undefined);
    renderApp(connector);
    await userEvent.click(await screen.findByTestId("rail-self-btn"));
    const rail = await screen.findByTestId("rail-notes");
    expect(await within(rail).findByTestId("session-note_1")).toBeInTheDocument();
    expect(within(rail).queryByRole("alert")).toBeNull();
  });
});

describe("voice in a note", () => {
  beforeEach(installVoice);

  it("records a voice message with the standard composer and shows it as an audio attachment", async () => {
    writeVoiceMode("voice", "avery");
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "", items: [] });
    renderApp(connector);
    await openNotesGroup();
    await userEvent.click(await screen.findByTestId("session-note_1"));
    await screen.findByTestId("session-detail");

    await holdMic();
    await releaseMic();
    await waitFor(() => expect(connector.notes[0].items).toHaveLength(1));
    const attachment = connector.notes[0].items[0].attachments?.[0] as Attachment | undefined;
    expect(attachment).toMatchObject({ kind: "audio", mime: "audio/webm" });
    expect(connector.notes[0].title).toBe("Voice note");
    expect((await screen.findAllByRole("group", { name: "voice message" })).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Voice note").length).toBeGreaterThan(0);
  });

  it("dictates into the field and sends the words as a note entry", async () => {
    writeVoiceMode("transcript", "avery");
    const connector = new FakeConnector();
    seedNote(connector, { id: "note_1", title: "", items: [] });
    renderApp(connector);
    await openNotesGroup();
    await userEvent.click(await screen.findByTestId("session-note_1"));
    await screen.findByTestId("session-detail");

    await holdMic();
    act(() => FakeSpeech.instances[0].say("remember the milk"));
    await releaseMic();
    const field = await screen.findByLabelText("message");
    expect(field).toHaveValue("remember the milk");
    expect(connector.notes[0].items).toHaveLength(0);
    await userEvent.click(screen.getByRole("button", { name: "send" }));
    await waitFor(() => expect(connector.notes[0].items).toHaveLength(1));
    expect(connector.notes[0].items[0]).toMatchObject({ text: "remember the milk" });
    expect(connector.notes[0].items[0].attachments).toBeUndefined();
  });

  it("takes voice notes in call mode: each utterance is saved and listening resumes without waiting for a reply", async () => {
    const listeners: Array<(event: DesktopSpeechEvent) => void> = [];
    const speech = {
      callStart: vi.fn(async () => ({ ok: true })),
      callStop: vi.fn(async () => ({ ok: true })),
      callListen: vi.fn(async () => ({ ok: true })),
      onEvent: vi.fn((listener: (event: DesktopSpeechEvent) => void) => {
        listeners.push(listener);
      }),
    };
    (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop = { platform: "darwin", speech };
    try {
      const connector = new FakeConnector();
      seedNote(connector, { id: "note_1", title: "", items: [] });
      renderApp(connector);
      await openNotesGroup();
      await userEvent.click(await screen.findByTestId("session-note_1"));
      await screen.findByTestId("session-detail");
      await waitFor(() => expect(listeners).toHaveLength(1));

      await userEvent.click(screen.getByTestId("voice-mode-trigger"));
      await userEvent.click(screen.getByTestId("voice-mode-call"));
      await userEvent.click(screen.getByTestId("composer-mic"));
      await waitFor(() => expect(speech.callStart).toHaveBeenCalledTimes(1));
      act(() => listeners[0]({ type: "listening", id: "utt-1" }));
      expect(screen.getByTestId("voice-call-status")).toHaveTextContent("listening — speak anytime");

      act(() =>
        listeners[0]({
          type: "final",
          id: "utt-1",
          text: "buy milk",
          durationMs: 700,
          mime: "audio/wav",
          audio: new Uint8Array([1, 2, 3]),
        }),
      );
      await waitFor(() => expect(connector.notes[0].items).toHaveLength(1));
      expect(connector.notes[0].items[0]).toMatchObject({
        text: "buy milk",
        attachments: [expect.objectContaining({ kind: "audio", mime: "audio/wav", durationMs: 700 })],
      });
      expect(connector.notes[0].title).toBe("buy milk");
      // a note has no agent to answer: the call keeps listening instead of waiting
      expect(screen.getByTestId("voice-call-status")).toHaveTextContent("listening — speak anytime");
      expect(screen.getByTestId("voice-call-status")).not.toHaveTextContent("waiting");
      await waitFor(() => expect(speech.callListen).toHaveBeenCalled());

      act(() => listeners[0]({ type: "listening", id: "utt-2" }));
      act(() => listeners[0]({ type: "final", id: "utt-2", text: "call mom" }));
      await waitFor(() => expect(connector.notes[0].items).toHaveLength(2));
      expect(connector.notes[0].items[1]).toMatchObject({ text: "call mom" });
      expect(connector.notes[0].items[1].attachments).toBeUndefined();

      await userEvent.click(screen.getByTestId("composer-mic"));
      await waitFor(() => expect(speech.callStop).toHaveBeenCalled());
    } finally {
      delete (window as unknown as { aviaryDesktop?: unknown }).aviaryDesktop;
      stopSpeech();
      resetSpeechForTests();
    }
  });
});
