import { useEffect, useRef, type MouseEvent as ReactMouseEvent } from "react";
import type { AgentVoice, Attachment, CurrentUser, SessionItem, TaskProgress } from "../types";
import { pairToolCalls, type ToolEntry } from "../lib/derive";
import { Code } from "./Code";
import { Markdown } from "./Markdown";
import { Attachments } from "./Media";
import { languageOf } from "../lib/highlight";
import { Avatar } from "../ui/Avatar";
import { Icon } from "../ui/Icon";
import { hasLiveProgress } from "../lib/progress";
import { canCopyImages, copyImageToClipboard, copyText } from "../lib/clipboard";
import { ContextMenu, useContextMenu, copyableLink, elementText, openFrameContextMenu, selectedTextWithin, type ContextMenuItem } from "./ContextMenu";
import { speakItem, stopSpeech, useSpeech } from "../lib/speech";

/** The harness stamps UTC; the reader's clock is local. */
function clockOf(at: string): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return at.slice(11, 16);
  return date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/**
 * A command is not a message: it is a line you can open. The head shows the tool and what it ran;
 * the body is the result that answered it, coloured by the language the tool ran. The call and its
 * result are one row — the harness sends them as two events, but the reader asked one question.
 */
function CommandItem({ entry }: { entry: ToolEntry }) {
  const { call, result } = entry;
  const tool = call.tool;
  const running = tool?.state === "start" && !result;
  const state = running ? "running" : "done";
  const lang = languageOf(tool?.name);
  // a paired result's text is the output; its summary is the last line when the harness sent no
  // bytes. An orphan result has no call to borrow a name or summary from.
  const output = result ? result.text || result.tool?.summary || "" : call.text;
  return (
    <details className="command" data-testid={`tool-${call.id}`} data-result-id={result?.id}>
      <summary className="command-head">
        <Icon name="chevron" size={12} className="command-caret" />
        <span className="command-name">{tool?.name ?? "tool"}</span>
        {tool?.summary && <span className="command-text">{tool.summary}</span>}
        <span className="command-state">{state}</span>
      </summary>
      <div className="command-body">
        {output ? (
          <Code text={output} lang={lang} />
        ) : (
          <p className="command-empty">{running ? "still running…" : "(no output captured)"}</p>
        )}
      </div>
    </details>
  );
}

/**
 * Who sits on the right of this conversation. A human in an Aviary chat; the peer agent in an a2a
 * exchange; a glyph for the nightly lane, a delegation or the agent's own system prompt. The avatar and
 * the alignment say who spoke, so they must name the actual counterparty, not "the user".
 */
export type Counterpart = {
  kind: "human" | "peer" | "dreaming" | "internal" | "feishu";
  name: string;
  seed?: string;
  hue?: number;
  initials?: string;
  image?: string;
};

/**
 * The transcript, as a chat reads: the agent's avatar, a bubble, and a footer quiet enough to ignore
 * until you need it (time and the model that served that turn). The counterparty is right-aligned with
 * their own face, so both sides of the conversation have an identity.
 */
export function Items({
  items,
  progress,
  origin,
  canSend,
  thinking,
  loading = false,
  error,
  onRetry,
  agent,
  user,
  counterpart,
  avatarHue,
  avatarInitials,
  avatarImage,
  onOpenLink,
  onOpenAttachment,
  onResend,
  onCancel,
  markdownUser = false,
}: {
  items: SessionItem[];
  /** the session's live tasks; they keep an empty transcript from claiming there is nothing yet, and
      the work rail above the composer renders them — never as a message bubble */
  progress?: TaskProgress[];
  /** a task reports outcomes; a session with no items means this connector has no transcript yet */
  origin?: "session" | "task";
  /** the field can take a message: an empty transcript is then an invitation, not a gap in the connector */
  canSend?: boolean;
  /** a turn is in progress: the agent is thinking, and the transcript says so in its own voice */
  thinking?: boolean;
  /** the detail read is still in flight: this is "not loaded yet", not "no history" */
  loading?: boolean;
  /** the detail read failed; the transcript is unknown, not empty */
  error?: string;
  /** read the transcript again after a failure */
  onRetry?: () => void;
  agent?: { id: string; name: string; voice?: AgentVoice };
  /** the signed-in human: their avatar sits on the right of their own messages */
  user?: CurrentUser;
  /** the other side of this session: human, peer agent, nightly lane, delegation or system */
  counterpart?: Counterpart;
  avatarHue?: number;
  avatarInitials?: string;
  /** the agent's own portrait, when it declared one */
  avatarImage?: string;
  /** an http(s) link in an agent's words: open it beside the conversation */
  onOpenLink?: (url: string) => void;
  /** a picture, payload or file: open it beside the conversation */
  onOpenAttachment?: (attachment: Attachment) => void;
  /** a refused line: send it again */
  onResend?: (item: SessionItem) => void;
  /** a refused line: take it back */
  onCancel?: (item: SessionItem) => void;
  /** notes to self are long-form writing: render the person's own lines as safe Markdown too */
  markdownUser?: boolean;
}) {
  const contextMenu = useContextMenu();
  const speech = useSpeech();
  const listRef = useRef<HTMLOListElement>(null);
  // Leaving a conversation stops its read-aloud; the voice does not follow the reader to another chat.
  useEffect(() => () => stopSpeech(), []);
  useEffect(() => {
    const onFrameMessage = (event: MessageEvent) => {
      if (event.origin !== "null" || !listRef.current) return;
      const frame = [...listRef.current.querySelectorAll("iframe")].find((item) => item.contentWindow === event.source);
      if (frame) openFrameContextMenu(frame, event.data, contextMenu.open);
    };
    window.addEventListener("message", onFrameMessage);
    return () => window.removeEventListener("message", onFrameMessage);
  }, [contextMenu.open]);
  const onContextMenu = (event: ReactMouseEvent<HTMLOListElement>) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;
    const image = target.closest("img") as HTMLImageElement | null;
    if (image && !image.closest(".avatar, .avatar-wrap") && image.closest(".item-body")) {
      // Let the browser's own menu handle pictures where the clipboard API cannot write images.
      if (!canCopyImages()) return;
      const urls = [
        image.getAttribute("data-copy-image"),
        image.getAttribute("data-copy-fallback"),
        image.currentSrc,
        image.src,
      ].filter((value): value is string => Boolean(value));
      const link = image.getAttribute("data-copy-link");
      const menu: ContextMenuItem[] = [
        {
          label: "Copy image",
          onSelect: () => copyImageToClipboard({ urls, element: image }),
          testId: "context-copy-image",
        },
      ];
      if (link) {
        menu.push({
          label: "Copy image address",
          onSelect: () => copyText(copyableLink(link)),
          testId: "context-copy-image-link",
        });
      }
      contextMenu.open(event, menu);
      return;
    }
    const selection = selectedTextWithin(event.currentTarget);
    const link = target.closest("a") as HTMLAnchorElement | null;
    const bubble = target.closest(".bubble");
    const command = target.closest(".command");
    const menu: ContextMenuItem[] = [];
    if (selection) {
      menu.push({ label: "Copy", onSelect: () => copyText(selection), testId: "context-copy-selection" });
    }
    if (link?.href) {
      menu.push({ label: "Copy link address", onSelect: () => copyText(link.href), testId: "context-copy-link" });
    }
    const message = elementText(bubble);
    if (message) {
      menu.push({ label: "Copy message", onSelect: () => copyText(message), testId: "context-copy-text" });
    }
    if (command) {
      const output = elementText(command.querySelector(".command-body") ?? command);
      if (output) {
        menu.push({ label: "Copy output", onSelect: () => copyText(output), testId: "context-copy-output" });
      }
    }
    if (menu.length > 0) contextMenu.open(event, menu);
  };
  if (loading && items.length === 0) {
    /* A slow harness must not read as an empty one. The dots are the same quiet mark the transcript
       uses for a working agent, so the pane has one vocabulary for "not yet". */
    return (
      <p className="empty transcript-loading" role="status" aria-live="polite" data-testid="transcript-loading">
        <span className="thinking-dots" aria-hidden="true">
          <span />
          <span />
          <span />
        </span>
        reading the transcript…
      </p>
    );
  }
  if (error && items.length === 0) {
    return (
      <div className="empty transcript-error" role="alert" data-testid="transcript-error">
        <p>could not read this transcript — {error}</p>
        {onRetry && (
          <button type="button" className="transcript-retry" onClick={onRetry}>
            try again
          </button>
        )}
      </div>
    );
  }
  if (items.length === 0 && !thinking && !hasLiveProgress(progress)) {
    if (origin === "task") {
      return (
        <p className="empty" data-testid="no-transcript">
          no transcript — a task reports outcomes, not messages
        </p>
      );
    }
    if (!canSend) {
      return (
        <p className="empty" data-testid="no-transcript">
          no transcript — this connector has no way to read one yet
        </p>
      );
    }
    // A new conversation gets an authored line scene rather than a sentence: a quiet desk, an open
    // laptop, and a speech bubble still typing. The composer below is the invitation.
    return (
      <div className="empty empty-intro" data-testid="no-transcript">
        <svg className="empty-illustration" viewBox="0 0 260 170" fill="none" aria-hidden="true">
          <g stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
            <path d="M24 150 Q130 138 236 150" opacity=".3" />
            <path d="M52 120 H208" opacity=".7" />
            <path d="M64 120 V148 M196 120 V148" opacity=".5" />
            <rect x="104" y="78" width="60" height="38" rx="4" />
            <path d="M96 120 H172" opacity=".8" />
            <path d="M100 116 H168" opacity=".35" />
            <path d="M112 88 H154 M112 96 H144 M112 104 H132" opacity=".55" />
            <path d="M184 108 h13 v9 a2 2 0 0 1 -2 2 h-9 a2 2 0 0 1 -2 -2 Z" />
            <path d="M197 110 q6 0 6 4 t-6 4" />
            <path d="M188 103 q-1 -3 1 -5 M192 103 q-1 -3 1 -5" opacity=".4" />
            <path d="M66 108 h16 l-2 10 h-12 Z" />
            <path d="M74 106 q-10 -8 -8 -20 q10 4 8 20 Z" opacity=".55" />
            <path d="M74 106 q9 -7 8 -19 q-9 3 -8 19 Z" opacity=".55" />
            <path d="M150 22 h74 a12 12 0 0 1 12 12 v26 a12 12 0 0 1 -12 12 h-42 l-10 10 v-10 h-22 a12 12 0 0 1 -12 -12 v-26 a12 12 0 0 1 12 -12 Z" />
            <path d="M58 44 q5 -6 10 0 q5 -6 10 0" opacity=".5" />
            <path d="M88 30 q4 -5 8 0 q4 -5 8 0" opacity=".35" />
            <path d="M216 12 q3 -4 6 0 q3 -4 6 0" opacity=".3" />
            <circle cx="228" cy="94" r="2" opacity=".4" />
            <path d="M40 88 h8 M44 84 v8" opacity=".35" />
          </g>
          <g className="empty-typing" stroke="none">
            <circle cx="174" cy="47" r="2.4" />
            <circle cx="188" cy="47" r="2.4" />
            <circle cx="202" cy="47" r="2.4" />
          </g>
        </svg>
        <span className="sr-only">a new conversation</span>
      </div>
    );
  }
  // A turn can be two hundred commands, and a column of them buries the conversation. Consecutive tool
  // rows become one badge — how many, still running or done — that opens to the command lines inside,
  // each of which still opens to its output.
  type Block = { kind: "item"; item: SessionItem } | { kind: "tools"; key: string; items: SessionItem[] };
  const blocks: Block[] = [];
  for (const item of items) {
    if (item.role !== "tool") {
      blocks.push({ kind: "item", item });
      continue;
    }
    const tail = blocks[blocks.length - 1];
    if (tail?.kind === "tools") tail.items.push(item);
    else blocks.push({ kind: "tools", key: item.id, items: [item] });
  }
  return (
    <>
    <ol ref={listRef} className="items" aria-label="transcript" onContextMenu={onContextMenu}>
      {blocks.map((block) => {
        if (block.kind === "tools") {
          const entries = pairToolCalls(block.items);
          const calls = entries.filter((entry) => entry.call.tool?.state === "start").length;
          const running = entries.some((entry) => entry.call.tool?.state === "start" && !entry.result);
          const count = calls || entries.length;
          return (
            <li key={`g-${block.key}`} className="item item-tool-row">
              <details className="tool-group" data-testid={`tool-group-${block.key}`}>
                <summary className="tool-group-head">
                  <Icon name="chevron" size={12} className="command-caret" />
                  <span className="tool-group-count">{count === 1 ? "1 tool call" : `${count} tool calls`}</span>
                  <span className="tool-group-state">{running ? "running" : "done"}</span>
                </summary>
                <div className="tool-group-body">
                  {entries.map((entry) => (
                    <CommandItem key={entry.call.id} entry={entry} />
                  ))}
                </div>
              </details>
            </li>
          );
        }
        const item = block.item;
        const explicit = item.sender;
        const userId = user?.id;
        const peerId = counterpart?.kind === "peer" ? (counterpart.seed ?? counterpart.name) : undefined;
        let mine = item.role === "user";
        if (explicit) {
          // The actor decides the side: you on the right, another human or agent on the left; a peer
          // in a2a stays the counterparty on the right; system lines keep the lane's own glyph.
          mine =
            explicit.kind === "human"
              ? explicit.id === userId
              : explicit.kind === "agent"
                ? Boolean(peerId && explicit.id === peerId)
                : item.role === "user";
        }
        const left = Boolean(explicit) && !mine;
        // A user-role line is only a human's when the counterparty is human. An a2a peer, the dream
        // lane and the agent's own system prompts also arrive as `user` — they are not "you".
        const speaksAgent = explicit
          ? explicit.kind !== "human"
          : !mine ||
            counterpart?.kind === "peer" ||
            counterpart?.kind === "dreaming" ||
            counterpart?.kind === "internal";
        const glyph =
          counterpart?.kind === "dreaming"
            ? "moon"
            : counterpart?.kind === "feishu"
              ? "people"
              : counterpart?.name === "delegation" || counterpart?.name === "task"
                ? "branch"
                : "settings";
        const senderName =
          explicit &&
          explicit.name &&
          !(explicit.kind === "human" && explicit.id === userId) &&
          !(explicit.kind === "agent" && explicit.id === agent?.id)
            ? explicit.name
            : undefined;
        const spokenName = mine
          ? explicit?.kind === "human" && explicit.id === userId
            ? "you"
            : (explicit?.name ?? counterpart?.name ?? "you")
          : (explicit?.name ?? agent?.name ?? "agent");
        return (
          <li
            key={item.id}
            className={`item item-${item.role}${left ? " item-left" : ""}`}
            data-testid={`item-${item.id}`}
          >
            {left && explicit && (
              explicit.kind === "human" ? (
                <Avatar
                  name={explicit.name ?? "human"}
                  seed={explicit.id}
                  hue={explicit.avatar?.hue}
                  initials={explicit.avatar?.initials}
                  image={explicit.avatar?.image}
                />
              ) : explicit.kind === "agent" ? (
                explicit.id === agent?.id ? (
                  agent && <Avatar name={agent.name} seed={agent.id} hue={avatarHue} initials={avatarInitials} image={avatarImage} />
                ) : (
                  <Avatar
                    name={explicit.name ?? "agent"}
                    seed={explicit.id}
                    hue={explicit.avatar?.hue}
                    initials={explicit.avatar?.initials}
                    image={explicit.avatar?.image}
                  />
                )
              ) : (
                <span className="item-glyph" aria-hidden="true">
                  <Icon name="settings" size={14} />
                </span>
              )
            )}
            {!left && !mine && agent && (
              <Avatar name={agent.name} seed={agent.id} hue={avatarHue} initials={avatarInitials} image={avatarImage} />
            )}
            {mine &&
              (explicit ? (
                explicit.kind === "human" ? (
                  <Avatar
                    name={explicit.name ?? user?.name ?? "you"}
                    seed={explicit.id}
                    hue={explicit.avatar?.hue}
                    initials={explicit.avatar?.initials}
                    image={explicit.avatar?.image ?? (explicit.id === userId ? user?.avatar : undefined)}
                  />
                ) : explicit.kind === "agent" ? (
                  <Avatar
                    name={explicit.name ?? counterpart?.name ?? "agent"}
                    seed={explicit.id}
                    hue={explicit.avatar?.hue ?? counterpart?.hue}
                    initials={explicit.avatar?.initials ?? counterpart?.initials}
                    image={explicit.avatar?.image ?? counterpart?.image}
                  />
                ) : (
                  counterpart && (
                    <span className="item-glyph" aria-hidden="true">
                      <Icon name={glyph} size={14} />
                    </span>
                  )
                )
              ) : (
                counterpart &&
                (counterpart.kind === "human" ? (
                  user && <Avatar name={user.name} seed={user.id} image={user.avatar} />
                ) : counterpart.kind === "peer" ? (
                  <Avatar
                    name={counterpart.name}
                    seed={counterpart.seed ?? counterpart.name}
                    hue={counterpart.hue}
                    initials={counterpart.initials}
                    image={counterpart.image}
                  />
                ) : (
                  <span className="item-glyph" aria-hidden="true">
                    <Icon name={glyph} size={14} />
                  </span>
                ))
              ))}
            <div className="item-body">
              {senderName && <span className="item-sender">{senderName}</span>}
              {item.attachments && item.attachments.length > 0 && (
                <Attachments attachments={item.attachments} onOpen={onOpenAttachment} />
              )}
              {item.text.trim() !== "" && (
                <div className={`bubble${speaksAgent || (markdownUser && mine) ? " bubble-md" : ""}`}>
                  {/* an agent (or a system prompt) writes Markdown; a human's words are shown as typed,
                      except in a note, where the person is writing long-form and opts into Markdown */}
                  {speaksAgent || (markdownUser && mine) ? (
                    <Markdown text={item.text} onOpenLink={onOpenLink} />
                  ) : (
                    <p>{item.text}</p>
                  )}
                </div>
              )}
              <div className="item-meta">
                {/* the avatar and the alignment say who spoke; a screen reader needs it in words */}
                <span className="sr-only">{spokenName}</span>
                <span>{clockOf(item.at)}</span>
                {item.undelivered && (
                  <>
                    <span className="item-undelivered">not delivered</span>
                    {(onResend || onCancel) && (
                      <span className="item-failed-actions">
                        {onResend && (
                          <button
                            type="button"
                            aria-label="send the message again"
                            onClick={() => onResend(item)}
                          >
                            resend
                          </button>
                        )}
                        {onCancel && (
                          <button
                            type="button"
                            className="is-quiet"
                            aria-label="take back the undelivered message"
                            onClick={() => onCancel(item)}
                          >
                            cancel
                          </button>
                        )}
                      </span>
                    )}
                  </>
                )}
                {item.servedBy && (
                  <span className="item-model">{`${item.servedBy.provider}/${item.servedBy.model}`}</span>
                )}
                {speaksAgent && item.text.trim() !== "" && (() => {
                  const reading = speech.itemId === item.id && speech.status !== "idle";
                  const failure =
                    speech.itemId === item.id && speech.status === "idle" ? speech.error : undefined;
                  return (
                    <>
                      <button
                        type="button"
                        className={`item-speak${reading ? " is-reading" : ""}`}
                        aria-label={reading ? "stop reading aloud" : "read aloud"}
                        aria-pressed={reading}
                        title={reading ? "stop reading aloud" : "read aloud"}
                        data-testid={`speak-${item.id}`}
                        onClick={() => {
                          // Only an agent's own line uses its configured voice; a peer's words in a hub
                          // thread keep the person's choice rather than borrowing this agent's voice.
                          const ownAgentVoice =
                            agent?.voice && (item.role === "assistant" || !item.sender || item.sender.id === agent.id)
                              ? agent.voice
                              : undefined;
                          void speakItem(item.id, item.text, {
                            userId,
                            ...(ownAgentVoice
                              ? {
                                  voiceId: ownAgentVoice.voiceId,
                                  ...(ownAgentVoice.modelId ? { modelId: ownAgentVoice.modelId } : {}),
                                }
                              : {}),
                          });
                        }}
                      >
                        <Icon name={reading ? "stop" : "volume"} size={13} />
                      </button>
                      {failure && (
                        <span className="item-speak-error" role="status">
                          {failure}
                        </span>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>
          </li>
        );
      })}
      {thinking && (
        /* the agent is thinking: a bubble in its own voice, so "running" is something you see in the
           conversation rather than a word in a chip */
        <li className="item item-assistant item-thinking" data-testid="thinking">
          {agent && <Avatar name={agent.name} seed={agent.id} hue={avatarHue} initials={avatarInitials} image={avatarImage} />}
          <div className="item-body">
            <div className="bubble is-thinking" role="status">
              <span className="sr-only">thinking</span>
              <span className="thinking-dots" aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            </div>
          </div>
        </li>
      )}
    </ol>
    {contextMenu.menu && <ContextMenu menu={contextMenu.menu} onClose={contextMenu.close} />}
    </>
  );
}
