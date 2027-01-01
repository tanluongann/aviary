// Authored icons, one stroke weight, currentColor — never unicode glyphs (DESIGN.md).
export type IconName =
  | "branch"
  | "chart"
  | "clock"
  | "external"
  | "chevron"
  | "close"
  | "thread"
  | "dot"
  | "check"
  | "alert"
  | "palette"
  | "sun"
  | "moon"
  | "settings"
  | "arrowUp"
  | "plus"
  | "mic"
  | "voiceBoth"
  | "stop"
  | "play"
  | "pause"
  | "volume"
  | "phone"
  | "file"
  | "cpu"
  | "layers"
  | "list"
  | "paperclip"
  | "panel"
  | "sidebar"
  | "window"
  | "image"
  | "video"
  | "pdf"
  | "search"
  | "more"
  | "home"
  | "people"
  | "person"
  | "robot"
  | "key"
  | "tag"
  | "pin"
  | "eye"
  | "eyeOff"
  | "lock"
  | "bell"
  | "download"
  | "share"
  | "note"
  | "trash";

const paths: Record<IconName, JSX.Element> = {
  branch: (
    <>
      <path d="M4 2.5v11" />
      <circle cx="4" cy="13.5" r="2" />
      <circle cx="12" cy="4.5" r="2" />
      <path d="M12 6.5a7 7 0 0 1-7 7" />
    </>
  ),
  chart: (
    <>
      <path d="M2.5 13.5h11" />
      <path d="M4.5 11V7.5" />
      <path d="M7.5 11V4.5" />
      <path d="M10.5 11V8" />
    </>
  ),
  /* a clock: the schedules section's glyph */
  clock: (
    <>
      <circle cx="8" cy="8" r="5.4" />
      <path d="M8 4.8V8l2.2 1.4" />
    </>
  ),
  external: (
    <>
      <path d="M6 3h7v7" />
      <path d="M13 3 3.5 12.5" />
    </>
  ),
  chevron: <path d="M6 4l4 4-4 4" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  palette: (
    <>
      <path d="M8 2.2a5.8 5.8 0 1 0 0 11.6c1.2 0 2-.6 2-1.5a1.4 1.4 0 0 1 1.4-1.4h1c1.4 0 2.4-.9 2.4-2.4A5.6 5.6 0 0 0 8 2.2z" />
      <path d="M5.9 6.2v.1M8.3 4.8v.1M10.7 6.4v.1" />
    </>
  ),
  sun: (
    <>
      <circle cx="8" cy="8" r="3.1" />
      <path d="M8 1.6v1.5M8 12.9v1.5M1.6 8h1.5M12.9 8h1.5M3.5 3.5l1 1M11.5 11.5l1 1M12.5 3.5l-1 1M4.5 11.5l-1 1" />
    </>
  ),
  moon: <path d="M13 9.4A5.6 5.6 0 0 1 6.6 3a5.6 5.6 0 1 0 6.4 6.4z" />,
  /* two lighter sliders: settings at 15 px without the three-knob weight of a gear or full set */
  settings: (
    <>
      <path d="M2.5 5.4h4.7M10.2 5.4h3.3" />
      <circle cx="8.7" cy="5.4" r="1.5" />
      <path d="M2.5 10.6h2.5M8 10.6h5.5" />
      <circle cx="6.5" cy="10.6" r="1.5" />
    </>
  ),
  thread: (
    <>
      <rect x="2.5" y="3" width="11" height="7.5" rx="2" />
      <path d="M6 10.5V13l2.6-2.5" />
    </>
  ),
  dot: <circle cx="8" cy="8" r="3.4" fill="currentColor" stroke="none" />,
  check: <path d="M3.5 8.5l3 3 6-7" />,
  alert: (
    <>
      <path d="M8 3l5.5 10h-11z" />
      <path d="M8 7v2.5" />
      <path d="M8 11.2v.6" />
    </>
  ),
  /* the send action: an arrow, so the button can be a square the weight of a line of text */
  arrowUp: <path d="M8 13V3.5M4 7.5 8 3.5l4 4" />,
  /* a new session: one line more than a dot, at the weight of the glyphs beside it */
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  /* voice: the capsule, the stand, and the floor — a microphone, not a speaker */
  mic: (
    <>
      <rect x="6" y="2.5" width="4" height="7" rx="2" />
      <path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v1.5" />
    </>
  ),
  /* both: a microphone with its written transcript beside it */
  voiceBoth: (
    <>
      <rect x="4.2" y="2.5" width="3.6" height="6.2" rx="1.8" />
      <path d="M2.2 7.2a3.8 3.8 0 0 0 7.6 0M6 10.9v1.8" />
      <path d="M10.2 5.2h3.2M10.2 8h3.2M10.2 10.8h2.2" />
    </>
  ),
  stop: <rect x="4.5" y="4.5" width="7" height="7" rx="1.2" />,
  play: <path d="M5 3.5l7 4.5-7 4.5z" />,
  pause: <path d="M6 4v8M10 4v8" />,
  /* voice call: a handset, distinct from the microphone */ 
  phone: (
    <path d="M4.1 2.5c.5 0 .9.3 1 .8l.3 1.5c.1.4-.1.8-.4 1.1l-.8.6c.7 1.5 1.9 2.7 3.4 3.4l.6-.8c.3-.3.7-.5 1.1-.4l1.5.3c.5.1.8.5.8 1v1.5c0 .7-.6 1.3-1.3 1.2-2.3-.3-4.1-1.3-5.4-2.6C3.6 9.3 2.6 7.5 2.3 5.2 2.2 4.5 2.8 4 3.5 4z" />
  ),
  /* read aloud: a speaker with two arcs, distinct from the microphone and the play triangle */
  volume: (
    <>
      <path d="M2.5 6h2.2L8 3.5v9L4.7 10H2.5z" />
      <path d="M10.4 5.9a2.9 2.9 0 0 1 0 4.2M12.2 4.1a5.4 5.4 0 0 1 0 7.8" />
    </>
  ),
  file: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3" />
    </>
  ),
  /* a chip: the harness section's glyph */
  cpu: (
    <>
      <rect x="4.5" y="4.5" width="7" height="7" rx="1.5" />
      <path d="M6.5 2v2.5M9.5 2v2.5M6.5 11.5V14M9.5 11.5V14" />
      <path d="M2 6.5h2.5M2 9.5h2.5M11.5 6.5H14M11.5 9.5H14" />
    </>
  ),
  /* stacked layers: the models section's glyph */
  layers: (
    <>
      <path d="M8 2.5 13.5 5.5 8 8.5 2.5 5.5z" />
      <path d="M2.5 8.5 8 11.5l5.5-3" />
    </>
  ),
  /* a short bulleted list: the tasks section's glyph */
  list: (
    <>
      <path d="M5.5 4.5h8M5.5 8h8M5.5 11.5h8" />
      <circle cx="3" cy="4.5" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="3" cy="8" r="0.8" fill="currentColor" stroke="none" />
      <circle cx="3" cy="11.5" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  /* attach: a clip, so a file picker is not the document glyph (that one is the file itself) */
  paperclip: <path d="M13 7.4 7.8 12.6a3 3 0 0 1-4.2-4.2l5.5-5.5a2 2 0 0 1 2.8 2.8l-5.5 5.5a1 1 0 0 1-1.4-1.4l4.9-4.9" />,
  /* a pane with a seam near its right edge: the content panel's own shape */
  panel: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="2" />
      <path d="M10 3v10" />
    </>
  ),
  /* the mirror shape: the left rail, whose collapse this control owns */
  sidebar: (
    <>
      <rect x="2.5" y="3" width="11" height="10" rx="2" />
      <path d="M6 3v10" />
    </>
  ),
  /* a separate window: two offset rectangles, the front one carrying the pane */
  window: (
    <>
      <rect x="2.5" y="4.5" width="8" height="8" rx="1.5" />
      <path d="M5.5 4.5V3.5a1 1 0 0 1 1-1h5a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1h-1" />
    </>
  ),
  /* a picture: frame, sun and horizon — not the file glyph with a letter on it */
  image: (
    <>
      <rect x="2.5" y="3.5" width="11" height="9" rx="2" />
      <circle cx="6" cy="6.5" r="1" />
      <path d="m3.5 11 3-2.7 2.2 2 1.8-1.5 2 1.7" />
    </>
  ),
  /* a clip: frame and play triangle, the same box as the picture glyph */
  video: (
    <>
      <rect x="2.5" y="3.5" width="11" height="9" rx="2" />
      <path d="M6.7 6 10 8l-3.3 2z" />
    </>
  ),
  /* a PDF: the document with its folded corner and two text rules */
  pdf: (
    <>
      <path d="M4 2.5h5l3 3v8H4z" />
      <path d="M9 2.5v3h3" />
      <path d="M6 8h4M6 10.5h4" />
    </>
  ),
  /* command/search: a lens and its handle, at the weight of the row glyphs */
  search: (
    <>
      <circle cx="7" cy="7" r="4.4" />
      <path d="m10.4 10.4 3.4 3.4" />
    </>
  ),
  /* the agent row's overview action: three dots, drawn as fills so they stay round at 16 px */
  more: (
    <>
      <circle cx="3.4" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="8" cy="8" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="12.6" cy="8" r="1.15" fill="currentColor" stroke="none" />
    </>
  ),
  /* the content panel's home: a house, one stroke, the same weight as the other glyphs */
  home: (
    <>
      <path d="M2.5 7.5 8 2.5l5.5 5" />
      <path d="M3.5 6.6v6.9h9V6.6" />
      <path d="M6.4 13.5v-4h3.2v4" />
    </>
  ),
  /* people: two heads and shoulders, the admin surface's glyph */
  people: (
    <>
      <circle cx="5.6" cy="5.2" r="2.2" />
      <path d="M1.6 13.4c0-2.2 1.8-4 4-4s4 1.8 4 4" />
      <circle cx="11.6" cy="6.2" r="1.7" />
      <path d="M9.9 9.9c.5-.3 1.1-.5 1.7-.5 1.8 0 3.2 1.4 3.2 3.2" />
    </>
  ),
  /* a single person: a user identity in the admin console */
  person: (
    <>
      <circle cx="8" cy="5" r="2.5" />
      <path d="M2.8 13.6c0-2.9 2.3-5.2 5.2-5.2s5.2 2.3 5.2 5.2" />
    </>
  ),
  /* a robot: an agent identity in the admin console */
  robot: (
    <>
      <rect x="2.5" y="4.5" width="11" height="8" rx="1.8" />
      <path d="M8 2v2.5" />
      <circle cx="8" cy="1.6" r="0.8" />
      <circle cx="5.8" cy="8" r="0.9" />
      <circle cx="10.2" cy="8" r="0.9" />
      <path d="M6.2 10.5h3.6" />
    </>
  ),
  /* a passkey: the bow and its two teeth, at the same weight as the other glyphs */
  key: (
    <>
      <circle cx="5" cy="5.5" r="2.6" />
      <path d="m6.9 7.4 6.1 6.1M9.5 10l1.6-1.6M11.5 12l1.6-1.6" />
    </>
  ),
  /* a tag: the label's outline, its hole, and the point it turns on — an agent's own labels */
  /* private/public mode: an open eye for private (everything visible), a crossed eye for public */
  eye: (
    <>
      <path d="M1.8 8s2.3-4.3 6.2-4.3S14.2 8 14.2 8s-2.3 4.3-6.2 4.3S1.8 8 1.8 8z" />
      <circle cx="8" cy="8" r="2" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M2.5 2.5l11 11" />
      <path d="M6.1 4.2A6.7 6.7 0 0 1 8 3.7c3.9 0 6.2 4.3 6.2 4.3a10.5 10.5 0 0 1-1.9 2.5M9.9 11.8a6.7 6.7 0 0 1-1.9.5C4.1 12.3 1.8 8 1.8 8a10.5 10.5 0 0 1 2.1-2.7" />
    </>
  ),
  /* a private/sensitive chat: a small padlock beside the session glyph */
  lock: (
    <>
      <rect x="3.2" y="7" width="9.6" height="6.5" rx="1.4" />
      <path d="M5.4 7V5.1a2.6 2.6 0 0 1 5.2 0V7" />
    </>
  ),
  bell: (
    <>
      <path d="M4 6.8a4 4 0 0 1 8 0c0 3 .9 4 1.6 4.6H2.4c.7-.6 1.6-1.6 1.6-4.6z" />
      <path d="M6.6 13.2a1.6 1.6 0 0 0 2.8 0" />
    </>
  ),
  tag: (
    <>
      <path d="M2.8 2.8h4.7c.3 0 .6.1.8.3l5 5a1.2 1.2 0 0 1 0 1.7l-2.9 2.9a1.2 1.2 0 0 1-1.7 0l-5-5a1.2 1.2 0 0 1-.3-.8V2.8z" />
      <circle cx="5.7" cy="5.7" r="1" />
    </>
  ),
  /* a thumbtack: the pin action and the pinned shelf's own label */
  pin: (
    <>
      <path d="M9.2 2.5H6.8l.5 3.3L5.2 7.4v1.1h5.6V7.4L8.7 5.8z" />
      <path d="M8 8.5v5" />
    </>
  ),
  /* save a file to the device: an arrow into a tray, not a second external-link glyph */
  download: (
    <>
      <path d="M8 2.5v8" />
      <path d="m4.5 7 3.5 3.5L11.5 7" />
      <path d="M3 13h10" />
    </>
  ),
  /* share through the OS: an arrow out of a box (the platform share-sheet shape) */
  note: (
    <>
      <path d="M3.5 2.5h9v11h-9z" />
      <path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3" />
    </>
  ),
  trash: (
    <>
      <path d="M3 4.5h10" />
      <path d="M6.5 4.5V3h3v1.5" />
      <path d="M4.5 4.5l.5 8.5h6l.5-8.5" />
    </>
  ),
  share: (
    <>
      <path d="M8 10.2V2.5" />
      <path d="M5 5.5 8 2.5l3 3" />
      <path d="M3.5 8.5v4.5h9V8.5" />
    </>
  ),
};

export function Icon({ name, size = 16, className }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      data-icon={name}
    >
      {paths[name]}
    </svg>
  );
}
