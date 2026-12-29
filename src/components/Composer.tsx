import { forwardRef, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import type { OutgoingAudio, OutgoingFile, Session } from "../types";
import { composerState } from "../lib/derive";
import { useUser } from "../lib/identity";
import { readSpeechLanguage, readVoiceMode, writeVoiceMode } from "../lib/prefs";
import { readDraft, writeDraft } from "../lib/drafts";
import {
  canVoiceCall,
  listenVoiceCall,
  onBargeIn,
  speakItem,
  startVoiceCall,
  stopSpeech,
  stopVoiceCall,
  type BargeInEvent,
} from "../lib/speech";
import {
  formatClock,
  startRecording,
  startTranscript,
  transcribeWithDesktop,
  voiceSupport,
  type ActiveRecording,
  type ActiveTranscript,
  type VoiceMode,
} from "../lib/voice";
import { Button } from "../ui/primitives";
import { Icon } from "../ui/Icon";

/** A voice note is a message, not a podcast; past this the recorder stops and sends what it has. */
export const MAX_VOICE_SECONDS = 120;

/** A pointer released sooner than this was a tap, not a hold: cancel instead of sending a blip. */
const HOLD_MIN_MS = 250;

/** The contract's file limits: eight files, 8 MiB decoded in total (HARNESS-API). */
export const MAX_FILES = 8;
export const MAX_FILE_BYTES = 8 * 1024 * 1024;

const MODE_LABEL: Record<VoiceMode, string> = { voice: "voice", transcript: "transcript", both: "both" };
const MODES: readonly VoiceMode[] = ["voice", "transcript", "both"];

export interface ComposerHandle {
  /** Add files picked or dropped outside the form (e.g. dropped anywhere on the conversation). */
  addFiles: (files: FileList | File[] | null) => boolean;
}

interface ComposerProps {
  session: Session;
  onSend: (text: string, audio?: OutgoingAudio, files?: OutgoingFile[], options?: { voice?: boolean }) => void;
  /** stop a running turn when the human speaks again during a pending voice call turn */
  onInterrupt?: () => Promise<boolean> | void;
  /** the session scope for the local draft; absent keeps the text only while mounted */
  draftKey?: string;
  /** a reason that outranks the session's own state — e.g. the harness is unreachable (SPEC §5.4) */
  blockedReason?: string;
  /** false when the harness cannot take a mid-turn message: the field must not promise one (§3.1) */
  canSteer?: boolean;
  /** the harness accepts an audio part; without it the mic can still dictate text */
  audioInput?: boolean;
  /** the harness accepts files and makes them readable to its agent; without it there is no paperclip */
  filesInput?: boolean;
  /** the session was just made: the cursor goes straight into the field */
  autoFocus?: boolean;
  /** the field's empty prompt; defaults to the session wording */
  placeholder?: string;
  /** shown in voice-call mode status; optional */
  agentName?: string;
  /** false for notes/self chats, where a call has no agent to answer */
  voiceCall?: boolean;
}

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
  { session, onSend, onInterrupt, blockedReason, canSteer = true, audioInput = false, filesInput = false, autoFocus = false, draftKey, placeholder, agentName, voiceCall = true },
  ref,
) {
  const user = useUser();
  const [text, setText] = useState(() => readDraft(draftKey, user.id));
  const field = useRef<HTMLTextAreaElement>(null);
  const state = composerState(session);
  const reason = blockedReason ?? (state.enabled ? undefined : state.reason);

  const support = useMemo(voiceSupport, []);
  const [dictationBroken, setDictationBroken] = useState(false);
  const transcriptionReason =
    support.dictationReason ??
    (dictationBroken ? "speech recognition stopped" : "this browser has no speech recognition");
  // a harness that takes files can receive the recording as a file even when its model cannot carry
  // an audio part; Feishu does the same, with the transcript beside it.
  const canRecord = support.record && (audioInput || filesInput);
  const canTranscribe = support.transcribe && !dictationBroken;
  const usable = (mode: VoiceMode) =>
    mode === "voice" ? canRecord : mode === "transcript" ? canTranscribe : canRecord && canTranscribe;
  const [mode, setMode] = useState<VoiceMode>(() => readVoiceMode(user.id));
  // a stored preference can outlive the harness or the browser that could serve it; the modes that
  // remain pick the closest one, and the preference itself is left alone for when they come back
  const effectiveMode: VoiceMode | undefined = usable(mode)
    ? mode
    : (["both", "voice", "transcript"] as const).find((candidate) => usable(candidate));
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [recording, setRecording] = useState(false);
  const [dictating, setDictating] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [heard, setHeard] = useState("");
  const [note, setNote] = useState<string>();
  const [bargeListening, setBargeListening] = useState(false);
  const [files, setFiles] = useState<OutgoingFile[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const filesRef = useRef(files);
  filesRef.current = files;
  const onSendRef = useRef(onSend);
  onSendRef.current = onSend;
  const onInterruptRef = useRef(onInterrupt);
  onInterruptRef.current = onInterrupt;
  const audioInputRef = useRef(audioInput);
  audioInputRef.current = audioInput;
  const filesInputRef = useRef(filesInput);
  filesInputRef.current = filesInput;
  /** the utterance a barge-in is capturing, and the draft that was in the field before it began */
  const bargeRef = useRef<{ id?: string; prior: string; active: boolean }>({ prior: "", active: false });
  const [callActive, setCallActive] = useState(false);
  const [callState, setCallState] = useState<"connecting" | "permission" | "listening" | "hearing" | "thinking" | "speaking" | "error">("connecting");
  const [callText, setCallText] = useState("");
  const [callError, setCallError] = useState<string>();
  const callRef = useRef<{ active: boolean; state: string; awaitingReply: boolean }>({
    active: false,
    state: "connecting",
    awaitingReply: false,
  });
  callRef.current.active = callActive;
  callRef.current.state = callState;
  const spokenCallIds = useRef<Set<string>>(new Set());
  const callStartedAt = useRef(0);

  const active = useRef<ActiveRecording>();
  const transcript = useRef<ActiveTranscript>();
  const timer = useRef<ReturnType<typeof setInterval>>();
  const startedAt = useRef(0);
  const heardRef = useRef("");
  const modeRef = useRef<VoiceMode | undefined>(effectiveMode);
  modeRef.current = effectiveMode;
  const sessionIdRef = useRef(session.id);
  sessionIdRef.current = session.id;
  /** hold-to-speak: a pointer is down on the mic, or was released before recording finished starting */
  const holding = useRef(false);
  const starting = useRef(false);
  const releasePending = useRef(false);
  const finishRef = useRef<() => Promise<void>>();
  const modeMenuRef = useRef<HTMLSpanElement>(null);

  // The field is as tall as what is in it — one line at rest, so the placeholder, mic and send share
  // one centre line; never taller than its own ceiling, past which it scrolls.
  const fit = () => {
    const el = field.current;
    if (!el) return;
    const style = getComputedStyle(el);
    const min = parseFloat(style.minHeight) || 0;
    const max = parseFloat(style.maxHeight) || Infinity;
    el.style.height = "0px";
    el.style.height = `${Math.max(min, Math.min(el.scrollHeight, max))}px`;
  };
  useLayoutEffect(fit, [text]);
  // and again on a resize, because a rotated phone re-wraps the same words onto a different number of lines
  useLayoutEffect(() => {
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);

  // Leaving the session must not leave the microphone open. The recorder is a device, not a preference.
  useEffect(
    () => () => {
      active.current?.cancel();
      transcript.current?.cancel();
      if (timer.current) clearInterval(timer.current);
      bargeRef.current.active = false;
      if (callRef.current.active) {
        callRef.current.active = false;
        void stopVoiceCall();
      }
      stopSpeech();
    },
    [],
  );

  const cancelBargeIn = () => {
    const barge = bargeRef.current;
    if (!barge.active) return;
    const prior = barge.prior;
    barge.active = false;
    barge.id = undefined;
    setBargeListening(false);
    setText(prior);
    setNote(undefined);
    stopSpeech();
  };
  const cancelBargeRef = useRef(cancelBargeIn);
  cancelBargeRef.current = cancelBargeIn;

  // Native hands-free barge-in: while a reply is read aloud, speaking stops it and streams the
  // human's words into the field. On the final pause, the existing voice mode decides between
  // keeping the words in the field (transcript) and sending them (voice/both); a bare "stop" only
  // ends the reading.
  useEffect(() => {
    return onBargeIn((event: BargeInEvent) => {
      const barge = bargeRef.current;
      const inCall = callRef.current.active;
      if (event.type === "listening") {
        if (!inCall) return;
        // While the agent is working the helper listens for an interrupting utterance; keep the
        // UI in "waiting" rather than claiming the turn is over.
        if (callRef.current.awaitingReply) return;
        callRef.current.state = "listening";
        setCallState("listening");
        setCallText("");
        setCallError(undefined);
        return;
      }
      if (event.type === "hearing") {
        if (!inCall) return;
        callRef.current.state = "hearing";
        setCallState("hearing");
        setCallText("");
        setCallError(undefined);
        return;
      }
      if (event.type === "call_permission") {
        if (!inCall) return;
        callRef.current.state = "permission";
        setCallState("permission");
        return;
      }
      if (event.type === "call_error") {
        if (!inCall) return;
        callRef.current.state = "error";
        setCallState("error");
        setCallError(event.error || "voice call failed");
        return;
      }
      if (event.type === "call_stopped") {
        callRef.current.awaitingReply = false;
        return;
      }
      if (event.type === "barge_in") {
        if (callRef.current.active) {
          callRef.current.awaitingReply = false;
          callRef.current.state = "hearing";
          setCallState("hearing");
          setCallText("");
          setCallError(undefined);
          return;
        }
        if (barge.active) return;
        barge.id = event.id;
        barge.active = true;
        barge.prior = textRef.current.trimEnd();
        setBargeListening(true);
        setNote(undefined);
        return;
      }
      if (event.type === "partial") {
        if (callRef.current.active) {
          callRef.current.state = "hearing";
          setCallState("hearing");
          setCallText(event.text.trim());
          return;
        }
        if (!barge.active || (barge.id && event.id !== barge.id)) return;
        const heard = event.text.trim();
        const prior = barge.prior;
        setText(prior ? (heard ? `${prior} ${heard}` : prior) : heard);
        return;
      }
      if (event.type === "cancelled" || event.type === "error") {
        if (callRef.current.active) {
          if (event.type === "error") {
            callRef.current.state = "error";
            setCallState("error");
            setCallError(event.error || "could not hear that — try again");
          } else if (callRef.current.state !== "speaking") {
            // Starting playback cancels any idle listening; that cancellation is not a turn ending.
            callRef.current.state = "listening";
            setCallState("listening");
            void listenVoiceCall();
          }
          return;
        }
        if (!barge.active || (barge.id && event.id !== barge.id)) return;
        barge.active = false;
        barge.id = undefined;
        setBargeListening(false);
        setText(barge.prior);
        setNote(event.type === "error" ? event.error || "could not hear that — try again" : undefined);
        return;
      }
      if (event.type !== "final") return;
      if (callRef.current.active) {
        const heard = event.text.trim();
        const stopWord = /^(stop|stop (reading|talking|speaking)|cancel|never ?mind|quiet|silence)[.!]?$/i.test(heard);
        if (stopWord) {
          const pending = callRef.current.awaitingReply;
          callRef.current.awaitingReply = false;
          if (pending) void onInterruptRef.current?.();
          callRef.current.state = "listening";
          setCallState("listening");
          setCallText("");
          setCallError(undefined);
          void listenVoiceCall();
          return;
        }
        if (!heard) {
          // Call turns are transcript turns: no speech means nothing to send; keep listening.
          if (callRef.current.awaitingReply) {
            callRef.current.state = "thinking";
            setCallState("thinking");
          } else {
            callRef.current.state = "listening";
            setCallState("listening");
            setCallText("");
          }
          void listenVoiceCall();
          return;
        }
        const wasAwaiting = callRef.current.awaitingReply || callRef.current.state === "thinking";
        callRef.current.awaitingReply = true;
        callRef.current.state = "thinking";
        setCallState("thinking");
        setCallText(heard);
        setCallError(undefined);
        const deliver = async () => {
          if (wasAwaiting) {
            try {
              await onInterruptRef.current?.();
            } catch {
              /* still send the new voice turn; the harness can supersede it if needed */
            }
          }
          onSendRef.current(heard, undefined, undefined, { voice: true });
          // Keep the helper listening while the agent thinks so speaking again can supersede it.
          if (callRef.current.active) void listenVoiceCall();
        };
        void deliver();
        return;
      }
      if (!barge.active || (barge.id && event.id !== barge.id)) return;
      barge.active = false;
      barge.id = undefined;
      setBargeListening(false);
      const prior = barge.prior;
      const heard = event.text.trim();
      const full = prior ? (heard ? `${prior} ${heard}` : prior) : heard;
      const audioBytes = ArrayBuffer.isView(event.audio)
        ? new Uint8Array(event.audio.buffer, event.audio.byteOffset, event.audio.byteLength)
        : undefined;
      const hasAudio = Boolean(audioBytes && audioBytes.byteLength > 0);
      // A bare interruption ("stop", "cancel") ends the reading; it is not a message to the agent.
      if (heard && /^(stop|stop (reading|talking|speaking)|cancel|never ?mind|quiet|silence)[.!]?$/i.test(heard)) {
        setText(prior);
        setNote(undefined);
        requestAnimationFrame(() => field.current?.focus());
        return;
      }
      if (!heard && !hasAudio) {
        setText(prior);
        setNote("no speech was heard — try again");
        return;
      }
      setNote(undefined);
      const chosen = modeRef.current ?? "both";
      if (chosen === "transcript") {
        setText(full);
        requestAnimationFrame(() => field.current?.focus());
        return;
      }
      const existing = filesRef.current;
      if (!hasAudio) {
        // The WAV could not be written (or the helper runs playback-only); still send the words.
        if (!heard) {
          setText(prior);
          setNote("no speech was heard — try again");
          return;
        }
        onSendRef.current(full, undefined, existing.length ? existing : undefined, { voice: true });
        setText("");
        setFiles([]);
        return;
      }
      const mime = event.mime || "audio/wav";
      const blob = new Blob([audioBytes as unknown as BlobPart], { type: mime });
      const durationMs = Number.isFinite(Number(event.durationMs)) ? Math.max(0, Number(event.durationMs)) : 0;
      if (audioInputRef.current) {
        onSendRef.current(full, { blob, mime, durationMs }, existing.length ? existing : undefined, { voice: true });
      } else if (filesInputRef.current) {
        const ext = mime.includes("wav") ? "wav" : "webm";
        onSendRef.current(full, undefined, [
          ...existing,
          { blob, name: `voice-note-${Date.now()}.${ext}`, mime },
        ], { voice: true });
      } else {
        onSendRef.current(full, undefined, undefined, { voice: true });
      }
      setText("");
      setFiles([]);
    });
  }, []);

  useEffect(() => {
    if (!bargeListening) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      cancelBargeRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [bargeListening]);

  const canCall = voiceCall && canVoiceCall();

  const startCall = async () => {
    if (!canCall || callRef.current.active) return;
    if (starting.current || active.current || transcript.current) cancel();
    stopSpeech();
    callRef.current.active = true;
    callRef.current.state = "connecting";
    callRef.current.awaitingReply = false;
    setCallActive(true);
    setCallState("connecting");
    setCallText("");
    setCallError(undefined);
    setModeMenuOpen(false);
    setNote(undefined);
    callStartedAt.current = Date.now();
    spokenCallIds.current = new Set(
      (session.items ?? [])
        .filter((item) => item.role === "assistant" && item.text.trim())
        .map((item) => item.id),
    );
    const result = await startVoiceCall(
      readSpeechLanguage(user.id) ?? (typeof navigator !== "undefined" ? navigator.language : undefined),
    );
    if (!result.ok) {
      callRef.current.active = false;
      setCallActive(false);
      setCallState("connecting");
      setNote(result.error || "voice call could not start");
    }
  };

  const endCall = async () => {
    if (!callRef.current.active) return;
    callRef.current.active = false;
    callRef.current.state = "connecting";
    callRef.current.awaitingReply = false;
    setCallActive(false);
    setCallState("connecting");
    setCallText("");
    setCallError(undefined);
    stopSpeech();
    await stopVoiceCall();
  };

  // Auto-read new agent replies while a call is live; the helper listens again when playback ends.
  useEffect(() => {
    if (!callActive) return;
    const startedAt = callStartedAt.current;
    // A transcript that finishes loading after startCall must not replay old replies.
    for (const item of session.items ?? []) {
      if (
        item.role === "assistant" &&
        item.text.trim() &&
        !spokenCallIds.current.has(item.id) &&
        startedAt > 0 &&
        Date.parse(item.at) < startedAt - 1000
      ) {
        spokenCallIds.current.add(item.id);
      }
    }
    const fresh = (session.items ?? []).filter(
      (item) => item.role === "assistant" && item.text.trim() && !spokenCallIds.current.has(item.id),
    );
    if (fresh.length === 0) return;
    for (const item of fresh) spokenCallIds.current.add(item.id);
    const reply = fresh[fresh.length - 1];
    callRef.current.awaitingReply = false;
    callRef.current.state = "speaking";
    setCallState("speaking");
    setCallText(reply.text.trim());
    setCallError(undefined);
    void speakItem(reply.id, reply.text, { userId: user.id, purpose: "call" }).then(() => {
      if (!callRef.current.active || callRef.current.state !== "speaking") return;
      void listenVoiceCall();
    });
  }, [session.items, callActive, user.id]);

  // A file picked in one conversation must not travel to another: the field is per session, the
  // preference is the only thing that survives a switch.
  useEffect(() => {
    setFiles([]);
    setNote(undefined);
  }, [session.id]);

  // The typed words are kept locally per chat, so a chat switch or a reload finds them in the field.
  // Sending (or emptying the field) removes the draft; the harness never sees an unsent line.
  useEffect(() => {
    if (!draftKey) return;
    writeDraft(draftKey, text, user.id);
  }, [draftKey, text, user.id]);

  const stopTimer = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = undefined;
  };

  const choose = (next: VoiceMode) => {
    if (!usable(next)) return;
    setMode(next);
    writeVoiceMode(next, user.id);
  };

  const cancel = () => {
    holding.current = false;
    starting.current = false;
    releasePending.current = false;
    setModeMenuOpen(false);
    active.current?.cancel();
    transcript.current?.cancel();
    active.current = undefined;
    transcript.current = undefined;
    stopTimer();
    heardRef.current = "";
    setHeard("");
    setSeconds(0);
    setRecording(false);
    setDictating(false);
    setNote(undefined);
  };

  /** Recognition stopped by itself or errored: reflect it instead of leaving the strip "listening…". */
  const onTranscriptError = (why: string) => {
    if (why === "aborted") return;
    const recognizer = transcript.current;
    transcript.current = undefined;
    recognizer?.cancel();
    setDictating(false);
    const permission = why === "not-allowed" || why === "service-not-allowed";
    setDictationBroken(true);
    const message = permission ? "microphone permission was refused" : "dictation is unavailable here";
    if (active.current) {
      // The microphone is still recording: keep the audio and send it as a voice note.
      heardRef.current = "";
      setHeard("");
      setNote(`${message} — recording a voice note instead`);
      return;
    }
    // Dictation-only session: end it and keep any partial words in the field for editing.
    stopTimer();
    setRecording(false);
    starting.current = false;
    holding.current = false;
    releasePending.current = false;
    setSeconds(0);
    const partial = heardRef.current.trim();
    heardRef.current = "";
    setHeard("");
    if (partial) {
      setText((prior) => (prior.trim() ? `${prior.trimEnd()}\n${partial}` : partial));
      setNote(`${message} — kept the words heard so far`);
    } else {
      setNote(`${message} — try a voice note instead`);
    }
  };

  /** The recognizer ended on its own (not through stop/cancel). */
  const onTranscriptEnded = (text: string) => {
    transcript.current = undefined;
    setDictating(false);
    if (text) {
      heardRef.current = text;
      setHeard(text);
    }
    if (!active.current) {
      // Dictation-only ended by itself: finish into the field.
      void finishRef.current?.();
    } else {
      setNote("dictation stopped — recording the voice note");
    }
  };

  /** Send a finished recording, with words when the composer has them. */
  const sendRecording = (audio: { blob: Blob; mime: string }, elapsed: number, words: string): boolean => {
    if (audioInput) {
      const audioNote = {
        blob: audio.blob,
        mime: audio.mime,
        durationMs: Math.round(elapsed * 1000),
      };
      onSend(words, audioNote, files.length ? files : undefined);
    } else if (filesInput) {
      // the harness takes files but not an audio part: the recording travels as a file beside the
      // transcript, which is the Feishu-equivalent path on a model that cannot represent sound.
      const ext = audio.mime.includes("ogg") ? "ogg" : audio.mime.includes("mp4") ? "m4a" : "webm";
      const note: OutgoingFile = {
        blob: audio.blob,
        name: `voice-note-${Date.now()}.${ext}`,
        mime: audio.mime || "audio/webm",
      };
      onSend(words, undefined, [...files, note]);
    } else {
      return false;
    }
    setFiles([]);
    return true;
  };

  const finish = async () => {
    const recorder = active.current;
    const recognizer = transcript.current;
    active.current = undefined;
    transcript.current = undefined;
    holding.current = false;
    starting.current = false;
    releasePending.current = false;
    setModeMenuOpen(false);
    stopTimer();
    const elapsed = Math.max(0, (Date.now() - startedAt.current) / 1000);
    setRecording(false);
    setDictating(false);
    const chosen = modeRef.current;
    const nativeToText = Boolean(recorder && chosen !== "voice" && support.nativeTranscribe && canTranscribe);
    let words = heardRef.current;
    if (recognizer) {
      try {
        words = (await recognizer.stop()) || words;
      } catch {
        /* the words heard so far are still worth keeping */
      }
    }
    const said = words.trim();
    heardRef.current = "";
    setHeard("");
    setSeconds(0);
    if (nativeToText && recorder) {
      // The macOS shell records the clip and transcribes it with SFSpeechRecognizer on release.
      const sessionId = session.id;
      try {
        const audio = await recorder.stop();
        setNote("transcribing…");
        const result = await transcribeWithDesktop(audio.blob);
        if (sessionIdRef.current !== sessionId) return;
        const spoken = (result.text ?? "").trim();
        if (!result.ok || !spoken) {
          const why = result.error || "no speech was recognized";
          if (chosen === "both" && sendRecording(audio, elapsed, "")) {
            setNote(`${why} — sent as a voice note`);
            return;
          }
          setNote(result.error || "no speech was recognized — try again");
          return;
        }
        setNote(undefined);
        if (chosen === "transcript") {
          setText((prior) => (prior.trim() ? `${prior.trimEnd()}\n${spoken}` : spoken));
          requestAnimationFrame(() => field.current?.focus());
          return;
        }
        sendRecording(audio, elapsed, spoken);
      } catch {
        setNote("the recording could not be saved");
      }
      return;
    }
    if (chosen === "transcript" || !recorder) {
      // dictation, or a recorder that could not start: the words go into the field for review
      if (said) {
        setText((prior) => (prior.trim() ? `${prior.trimEnd()}\n${said}` : said));
        requestAnimationFrame(() => field.current?.focus());
      } else setNote("no speech was recognized — try again");
      recorder?.cancel();
      return;
    }
    try {
      const audio = await recorder.stop();
      sendRecording(audio, elapsed, chosen === "both" ? said : "");
    } catch {
      setNote("the recording could not be saved");
    }
  };
  finishRef.current = finish;

  const start = async (held = false) => {
    if (!effectiveMode || starting.current || active.current || transcript.current) return;
    // push-to-interrupt: the microphone takes the floor from a reply that is being read aloud
    if (bargeRef.current.active) {
      bargeRef.current.active = false;
      bargeRef.current.id = undefined;
      setBargeListening(false);
      setText(bargeRef.current.prior);
    }
    stopSpeech();
    starting.current = true;
    if (held) {
      holding.current = true;
      releasePending.current = false;
    }
    setModeMenuOpen(false);
    setNote(undefined);
    setHeard("");
    heardRef.current = "";
    const chosen = effectiveMode;
    const wantAudio = chosen !== "transcript";
    const wantText = chosen !== "voice" && canTranscribe;
    const nativeToText = Boolean(support.nativeTranscribe && wantText);
    if (wantAudio || nativeToText) {
      try {
        active.current = await startRecording();
      } catch {
        setNote("microphone unavailable — check the browser's permission");
        if (!wantText || nativeToText) {
          starting.current = false;
          holding.current = false;
          releasePending.current = false;
          return;
        }
      }
    }
    if (wantText) {
      if (nativeToText) {
        if (active.current) setDictating(true);
      } else {
        transcript.current = startTranscript(
          (words) => {
            heardRef.current = words;
            setHeard(words);
          },
          (why) => onTranscriptError(why),
          (text) => onTranscriptEnded(text),
        );
        if (transcript.current) setDictating(true);
        else setNote((current) => current ?? support.dictationReason ?? "speech recognition is unavailable in this browser");
      }
    }
    if (!active.current && !transcript.current) {
      starting.current = false;
      holding.current = false;
      releasePending.current = false;
      return;
    }
    starting.current = false;
    startedAt.current = Date.now();
    setSeconds(0);
    setRecording(true);
    timer.current = setInterval(() => {
      const elapsed = (Date.now() - startedAt.current) / 1000;
      setSeconds(elapsed);
      if (elapsed >= MAX_VOICE_SECONDS) void finishRef.current?.();
    }, 250);
    if (releasePending.current) {
      // the pointer was released while getUserMedia was still answering: a tap, not a hold
      releasePending.current = false;
      holding.current = false;
      cancel();
    }
  };

  const toggleMic = () => {
    if (starting.current) return;
    if (active.current || transcript.current || recording) void finish();
    else void start(false);
  };

  // The idle mode picker closes when the pointer goes elsewhere or Escape is pressed.
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onPointer = (event: PointerEvent) => {
      if (!modeMenuRef.current?.contains(event.target as Node)) setModeMenuOpen(false);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setModeMenuOpen(false);
    };
    window.addEventListener("pointerdown", onPointer);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", onPointer);
      window.removeEventListener("keydown", onKey);
    };
  }, [modeMenuOpen]);

  /** Hold the mic to speak; releasing anywhere ends the recording (voice/both send, transcript fills
   *  the field). Keyboard activation uses toggleMic as before. */
  const beginHold = (event: ReactPointerEvent<HTMLButtonElement>) => {
    // secondary mouse buttons do not start a hold; a synthetic pointer event without `button` is primary
    if ((typeof event.button === "number" && event.button !== 0) || starting.current || active.current || transcript.current) return;
    event.preventDefault();
    holding.current = true;
    releasePending.current = false;
    void start(true);
  };

  // A pointer released anywhere ends the hold, even after the mic button has been replaced by the
  // recording strip (so the button cannot receive its own pointerup).
  useEffect(() => {
    const release = () => {
      if (!holding.current) return;
      holding.current = false;
      if (starting.current) {
        releasePending.current = true;
        return;
      }
      if (!active.current && !transcript.current) return;
      if (Date.now() - startedAt.current < HOLD_MIN_MS) {
        cancel();
        return;
      }
      void finishRef.current?.();
    };
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }, []);

  /** A picked, pasted or dropped batch is a suggestion: keep what fits, say why the rest did not. */
  const addFiles = (picked: FileList | File[] | null): boolean => {
    if (!filesInput || !picked?.length) return false;
    const next = [...files];
    const before = next.length;
    let total = next.reduce((sum, file) => sum + file.blob.size, 0);
    let problem: string | undefined;
    for (const file of Array.from(picked)) {
      // a clipboard image may arrive without a name; give it one the harness can write
      const name =
        file.name?.trim() || `pasted-${Date.now()}-${next.length}.${file.type.split("/")[1] || "bin"}`;
      if (next.length >= MAX_FILES) {
        problem = `at most ${MAX_FILES} files per message`;
        break;
      }
      if (!file.size) {
        problem = `${name} is empty`;
        continue;
      }
      if (total + file.size > MAX_FILE_BYTES) {
        problem = "files are too large; 8 MiB in total";
        break;
      }
      total += file.size;
      next.push({ blob: file, name, mime: file.type || "application/octet-stream" });
    }
    setFiles(next);
    setNote(problem);
    return next.length > before;
  };
  useImperativeHandle(ref, () => ({ addFiles }), [files, filesInput]);

  if (callActive) {
    const status =
      callState === "connecting"
        ? "connecting voice call…"
        : callState === "permission"
          ? "allow Microphone for Aviary Speech to start the call…"
          : callState === "listening"
          ? "listening — speak anytime"
          : callState === "hearing"
            ? "hearing you…"
            : callState === "thinking"
              ? agentName
                ? `waiting for ${agentName}…`
                : "waiting for a reply…"
              : callState === "speaking"
                ? "speaking — start talking to interrupt"
                : "voice call needs attention";
    return (
      <div className="composer">
        <div className={`composer-field voice-call is-${callState}`} data-testid="voice-call">
          <span className="voice-call-icon" aria-hidden="true">
            <Icon name={callState === "speaking" ? "volume" : "phone"} size={16} />
          </span>
          <div className="voice-call-body">
            <span className="voice-call-status" role="status" data-testid="voice-call-status">
              {status}
            </span>
            {callError ? (
              <span className="voice-call-error" role="alert">
                {callError}
              </span>
            ) : callText ? (
              <span className="voice-call-text">{callText}</span>
            ) : null}
          </div>
          <button
            type="button"
            className="composer-icon voice-call-end"
            aria-label="end voice call"
            title="end voice call"
            onClick={() => void endCall()}
            data-testid="voice-call-end"
          >
            <Icon name="close" size={14} />
          </button>
        </div>
      </div>
    );
  }

  if (reason) {
    // the region stays where the composer would be, wearing the composer's shape: a window without a
    // send block is a different window, and a floating line at the bottom read as a stray note
    return (
      <div className="composer">
        <div className="composer-field is-off">
          <p className="composer-off" data-testid="composer-reason">
            cannot send: {reason}
          </p>
        </div>
      </div>
    );
  }

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed && files.length === 0) return;
    stopSpeech();
    if (files.length) onSend(trimmed, undefined, files);
    else onSend(trimmed);
    setText("");
    setFiles([]);
    setNote(undefined);
  };

  /** A screenshot pasted into the field is an attachment, not a data URL in the text. */
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!filesInput) return;
    const data = event.clipboardData;
    if (!data) return;
    const pasted: File[] = [];
    for (const item of Array.from(data.items ?? [])) {
      if (item.kind !== "file") continue;
      const file = item.getAsFile();
      if (file) pasted.push(file);
    }
    if (pasted.length === 0 && data.files?.length) pasted.push(...Array.from(data.files));
    if (pasted.length === 0) return;
    event.preventDefault();
    addFiles(pasted);
  };

  const removeFile = (index: number) => setFiles((current) => current.filter((_, at) => at !== index));

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter sends and Shift+Enter is a newline, the way every chat field works. The Enter that commits
    // an IME composition is not a send: the standard reports it as `isComposing`, Safari as keyCode 229.
    if (event.key !== "Enter" || event.shiftKey) return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    submit();
  };

  const modeReason = (candidate: VoiceMode) => {
    if (candidate === "transcript") return canTranscribe ? undefined : transcriptionReason;
    if (!support.record) return "this browser cannot record audio";
    if (!audioInput && !filesInput) return "this harness accepts text only";
    if (candidate === "both" && !canTranscribe) return transcriptionReason;
    return "this browser cannot record audio";
  };

  const modeButtons = (onDone?: () =>
    void) =>
    MODES.map((candidate) => (
      <button
        key={candidate}
        type="button"
        className={`chip chip-interactive voice-mode${effectiveMode === candidate ? " chip-on" : ""}`}
        aria-pressed={effectiveMode === candidate}
        disabled={!usable(candidate)}
        title={usable(candidate) ? undefined : modeReason(candidate)}
        onClick={() => {
          choose(candidate);
          onDone?.();
        }}
      >
        {MODE_LABEL[candidate]}
      </button>
    ));

  /** The voice-mode picker: a compact trigger whose popover holds the three choices. Idle on a
   *  phone it is just the settings glyph (the label is hidden there); while recording it keeps the
   *  current mode word, because the recording strip has room for one chip and not three. */
  const modePicker = effectiveMode ? (
    <span className="voice-mode-menu" ref={modeMenuRef}>
      <button
        type="button"
        className="chip chip-interactive voice-mode voice-mode-trigger"
        aria-label={`voice mode: ${MODE_LABEL[effectiveMode]}`}
        aria-haspopup="dialog"
        aria-expanded={modeMenuOpen}
        title="Choose how the microphone sends: voice note, transcript, or both"
        onClick={() => setModeMenuOpen((open) => !open)}
        data-testid="voice-mode-trigger"
      >
        <span className="voice-mode-label">{MODE_LABEL[effectiveMode]}</span>
        <Icon name="chevron" size={10} className="voice-mode-chevron" />
        <Icon name="settings" size={14} className="voice-mode-icon" />
      </button>
      {modeMenuOpen && (
        <span className="popover voice-mode-popover" role="dialog" aria-label="voice mode">
          <span className="voice-modes">{modeButtons(() => setModeMenuOpen(false))}</span>
          {!canTranscribe && support.dictationReason && (
            <span className="voice-mode-hint">{support.dictationReason}</span>
          )}
          {canCall && (
            <>
              <span className="voice-mode-sep" aria-hidden="true" />
              <button
                type="button"
                className="voice-call-start"
                aria-label="start voice call"
                title="Hands-free call: replies are read aloud and speaking interrupts"
                onClick={() => void startCall()}
                data-testid="voice-call-start"
              >
                <Icon name="phone" size={14} />
                <span>voice call</span>
              </button>
            </>
          )}
        </span>
      )}
    </span>
  ) : null;

  return (
    <form className="composer" aria-label="compose" onSubmit={(event) => { event.preventDefault(); submit(); }}>
      <div className={`composer-field${recording ? " is-recording" : ""}${!recording && files.length ? " has-files" : ""}`}>
        {!recording && files.length > 0 && (
          <div className="composer-files" aria-label="attached files">
            {files.map((file, index) => (
              <span className="composer-file" key={`${file.name}-${index}`}>
                <Icon name="file" size={12} />
                <span className="composer-file-name">{file.name}</span>
                <button
                  type="button"
                  className="composer-file-remove"
                  aria-label={`remove ${file.name}`}
                  onClick={() => removeFile(index)}
                >
                  <Icon name="close" size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
        {recording ? (
          <div className="voice-recorder" role="group" aria-label="voice message">
            <span className="voice-dot" aria-hidden="true" />
            <span className="voice-timer" aria-label={`recording ${formatClock(seconds)}`}>
              {formatClock(seconds)}
            </span>
            {modePicker}
            <p className="voice-heard" aria-live="polite">
              {heard || (dictating ? "listening…" : "recording…")}
            </p>
            <button type="button" className="composer-icon" aria-label="discard recording" onClick={cancel}>
              <Icon name="close" size={14} />
            </button>
            <button
              type="button"
              className="composer-icon is-primary"
              aria-label={effectiveMode === "transcript" ? "stop dictation" : "stop and send recording"}
              onClick={() => void finish()}
            >
              <Icon name="stop" size={14} />
            </button>
          </div>
        ) : (
          <>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(event) => {
                addFiles(event.target.files);
                event.target.value = "";
              }}
            />
            {filesInput && (
              <Button variant="quiet" ariaLabel="attach files" onClick={() => fileInput.current?.click()}>
                <Icon name="paperclip" size={16} />
              </Button>
            )}
            {effectiveMode && (
              <span className="voice-control">
                <button
                  type="button"
                  className="btn btn-quiet composer-mic"
                  aria-label="record a voice message"
                  title={effectiveMode === "transcript" ? "Hold to dictate, release to finish" : "Hold to speak, release to send"}
                  onPointerDown={beginHold}
                  onClick={(event) => {
                    if (event.detail === 0) toggleMic();
                  }}
                  onContextMenu={(event) => event.preventDefault()}
                  data-testid="composer-mic"
                >
                  <Icon name="mic" size={16} />
                </button>
                {modePicker}
              </span>
            )}
            <textarea
              ref={field}
              aria-label="message"
              autoFocus={autoFocus}
              value={text}
              onChange={(event) => setText(event.target.value)}
              onKeyDown={onKeyDown}
              onPaste={onPaste}
              rows={1}
              placeholder={placeholder ?? (session.status === "running" && canSteer ? "steer the running turn…" : "message…")}
            />
            <Button type="submit" variant="primary" ariaLabel="send" disabled={!text.trim() && files.length === 0}>
              <Icon name="arrowUp" size={16} />
            </Button>
          </>
        )}
      </div>
      {(note || bargeListening) && (
        <p className={`composer-note${bargeListening ? " is-listening" : ""}`} role="status">
          {bargeListening
            ? (effectiveMode ?? mode) === "transcript"
              ? "listening — pause to finish"
              : "listening — pause to send"
            : note}
          {bargeListening && (
            <button type="button" className="composer-barge-cancel" onClick={cancelBargeIn}>
              cancel
            </button>
          )}
        </p>
      )}
    </form>
  )});
