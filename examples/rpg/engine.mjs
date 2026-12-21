#!/usr/bin/env node
// The Lantern Vault — a deterministic little RPG whose board is one Aviary artifact.
//
// The agent is the game master and owns the fiction; this engine owns the numbers, the state file and
// the rendered view. Every beat is one call, one state write, one artifact write. The page is a view:
// it sends `MOVE: …` through the artifact channel (see docs/CONTENT-BRIDGE.md) and the next turn
// reloads it with the new state.
//
// Commands:
//   node engine.mjs new    --session <id> [--workspace <dir>] [--seed <n>] [--art <file>]
//   node engine.mjs move   --session <id> --move "<words>" [--workspace <dir>] [--art <file>]
//   node engine.mjs render --session <id> [--workspace <dir>] [--art <file>]
//
// A move prints one JSON beat on stdout for the game master; a refusal exits non-zero and prints the
// reason on stderr. The state is authoritative; the HTML is disposable.

import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { extname, join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const HERE = import.meta.dirname;
const TEMPLATE_PATH = join(HERE, "template.html");
const SESSION_RE = /^[A-Za-z0-9._:-]+$/;
const ARTIFACT_NAME = "game.html";
const MAX_PAGE_BYTES = 256 * 1024;
/** base64 adds a third; this leaves room for the template and inline CSS in the 256 KiB artifact cap */
const MAX_ART_BYTES = 160 * 1024;
const LOG_KEEP = 40;
const LOG_SHOW = 10;

const ROOMS = {
  threshold: {
    name: "The Threshold",
    intro: "A wet stair descends from the door. Somewhere below, a chain moves.",
    next: "gallery",
    nextLabel: "enter the gallery",
    scene: "threshold",
  },
  gallery: {
    name: "The Cold Gallery",
    intro: "Arches repeat into the dark. Your breath hangs; something pale waits between them.",
    next: "vault",
    nextLabel: "descend to the vault",
    scene: "gallery",
  },
  vault: {
    name: "The Warden's Vault",
    intro: "A round door stands open. A brass figure turns its head.",
    next: null,
    nextLabel: null,
    scene: "vault",
  },
};

const FOES = {
  gallery: { name: "the Pale Shade", hp: 6, min: 1, max: 3, line: "The shade unfolds from the cold." },
  vault: { name: "the Lantern Warden", hp: 9, min: 2, max: 4, line: "A brass hand closes on the chain." },
};

const ART_MIME = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

/* ---- randomness: a beat is replayable from (seed, turn) ---- */

export function hashSeed(text) {
  let h = 2166136261;
  for (let i = 0; i < String(text).length; i += 1) {
    h ^= String(text).charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function rngFor(state) {
  return mulberry32(hashSeed(`${state.seed}:${state.turn}`));
}

const d = (rng, sides) => 1 + Math.floor(rng() * sides);

/* ---- state ---- */

export function newGame(session, seed = 1) {
  const state = {
    version: 1,
    session,
    seed: Number.isFinite(seed) ? seed : 1,
    turn: 0,
    room: "threshold",
    hero: { hp: 12, maxHp: 12, focus: 0, gold: 0, items: ["a dented lantern"] },
    foe: null,
    ending: null,
    searched: {},
    log: [],
  };
  addLog(state, "system", "The door closes behind you. The Lantern Vault is quiet.");
  addLog(state, "info", ROOMS.threshold.intro);
  return state;
}

function addLog(state, kind, text) {
  state.log.push({ turn: state.turn, kind, text });
  if (state.log.length > LOG_KEEP) state.log.splice(0, state.log.length - LOG_KEEP);
}

function snapshot(state) {
  return {
    logLen: state.log.length,
    hp: state.hero.hp,
    focus: state.hero.focus,
    gold: state.hero.gold,
    foeHp: state.foe?.hp ?? 0,
  };
}

/** What the panel's controls say, and what the agent gets back after a beat. */
export function parseMove(raw) {
  const text = String(raw ?? "").trim().toLowerCase();
  if (!text) return "improvise";
  if (/^(new|restart|reset|again)\b/.test(text)) return "new";
  if (/\b(attack|hit|strike|slash|fight|kill)\b/.test(text)) return "attack";
  if (/\b(guard|defend|brace|block|shield|rest)\b/.test(text)) return "guard";
  if (/\b(search|look|examine|inspect|loot|scout|explore)\b/.test(text)) return "search";
  if (/\b(flee|run|retreat|escape|leave)\b/.test(text)) return "flee";
  if (/\b(onward|go on|enter|descend|continue|forward|next)\b/.test(text)) return "onward";
  return "improvise";
}

export function applyMove(state, rawMove, supplied) {
  const raw = String(rawMove ?? "").trim();
  if (!raw) throw new Error("the move is empty");
  const before = snapshot(state);
  const move = parseMove(raw);

  if (move === "new") {
    Object.assign(state, newGame(state.session, state.seed));
    // a reset is a new story, not a delta against the old one
    return beat(state, snapshot(state), raw, { logFrom: 0 });
  }
  if (state.ending) {
    state.turn += 1;
    addLog(state, "info", "This story is over. Start a new game.");
    return beat(state, before, raw);
  }

  state.turn += 1;
  addLog(state, "move", `You: ${raw}`);
  const rng = supplied ?? rngFor(state);

  if (move === "attack") attack(state, rng);
  else if (move === "guard") guard(state, rng);
  else if (move === "search") search(state, rng);
  else if (move === "flee") flee(state, rng);
  else if (move === "onward") onward(state);
  else improvise(state, raw, rng);

  return beat(state, before, raw);
}

function attack(state, rng) {
  if (!state.foe) {
    addLog(state, "info", "There is nothing here to strike; the way on is open.");
    return;
  }
  let bonus = 0;
  if (state.hero.focus > 0) {
    state.hero.focus -= 1;
    bonus = 2;
    addLog(state, "info", "You spend a point of focus.");
  }
  const damage = 2 + d(rng, 6) + bonus;
  state.foe.hp = Math.max(0, state.foe.hp - damage);
  addLog(state, "good", `You hit ${cap(state.foe.name)} for ${damage}.`);
  if (state.foe.hp === 0) {
    foeDown(state);
    return;
  }
  foeTurn(state, rng);
}

function guard(state, rng) {
  if (!state.foe) {
    const healed = Math.min(2, state.hero.maxHp - state.hero.hp);
    state.hero.hp += healed;
    addLog(state, healed ? "good" : "info", healed ? `You rest and recover ${healed} HP.` : "You are already whole.");
    return;
  }
  state.hero.focus = Math.min(3, state.hero.focus + 2);
  addLog(state, "info", "You brace behind the lantern. (+2 focus)");
  foeTurn(state, rng, 2);
}

function search(state, rng) {
  if (state.foe) {
    const roll = d(rng, 20) + state.hero.focus;
    if (roll >= 13) {
      state.hero.focus = Math.min(3, state.hero.focus + 1);
      state.hero.gold += 2;
      addLog(state, "good", "You find an opening — and a coin on the floor. (+1 focus, +2 gold)");
    } else {
      addLog(state, "info", "You look for an opening and find none.");
      foeTurn(state, rng);
    }
    return;
  }
  if (state.searched[state.room]) {
    addLog(state, "info", "You have picked this room clean.");
    return;
  }
  state.searched[state.room] = true;
  if (state.room === "threshold") {
    state.hero.focus = Math.min(3, state.hero.focus + 1);
    state.hero.gold += 2;
    addLog(state, "good", "Behind the door: a dry torch and 2 gold. (+1 focus)");
    return;
  }
  const gold = 2 + d(rng, 4);
  state.hero.gold += gold;
  addLog(state, "good", `You search ${ROOMS[state.room].name.toLowerCase()} and find ${gold} gold.`);
}

function flee(state, rng) {
  if (!state.foe) {
    state.ending = "escaped";
    addLog(state, "system", "You leave the vault. Whatever is down there stays down there.");
    return;
  }
  const roll = d(rng, 20) + state.hero.focus;
  if (roll >= 12) {
    const from = state.room;
    state.foe = null;
    if (from === "vault") {
      state.ending = "escaped";
      addLog(state, "system", "You run from the vault, the chain ringing behind you.");
    } else {
      state.room = "threshold";
      addLog(state, "info", "You slip back to the Threshold, the shade's cry fading.");
    }
    return;
  }
  addLog(state, "info", "You turn to run — too slow.");
  foeTurn(state, rng);
}

function onward(state) {
  if (state.foe) {
    addLog(state, "info", "The way is blocked.");
    return;
  }
  const room = ROOMS[state.room];
  if (!room.next) {
    addLog(state, "info", "There is nowhere further to go.");
    return;
  }
  state.room = room.next;
  addLog(state, "info", ROOMS[state.room].intro);
  const foe = FOES[state.room];
  if (foe) {
    state.foe = { name: foe.name, hp: foe.hp, maxHp: foe.hp, min: foe.min, max: foe.max, line: foe.line };
    addLog(state, "system", foe.line);
  }
}

function improvise(state, raw, rng) {
  const roll = d(rng, 20) + state.hero.focus;
  addLog(state, "info", `You try: ${raw}.`);
  if (roll >= 13) {
    state.hero.focus = Math.min(3, state.hero.focus + 1);
    addLog(state, "good", "It works better than expected. (+1 focus)");
  } else if (roll >= 6) {
    addLog(state, "info", "Nothing comes of it.");
  } else {
    state.hero.hp = Math.max(0, state.hero.hp - 1);
    addLog(state, "hit", "It goes badly. (-1 HP)");
    if (state.hero.hp === 0) {
      state.ending = "defeat";
      state.foe = null;
      addLog(state, "system", "The dark takes you. The lantern rolls away.");
      return;
    }
  }
  if (state.foe && !state.ending) foeTurn(state, rng);
}

function foeTurn(state, rng, reduction = 0) {
  if (!state.foe || state.ending) return;
  const damage = Math.max(0, state.foe.min + Math.floor(rng() * (state.foe.max - state.foe.min + 1)) - reduction);
  if (damage === 0) {
    addLog(state, "info", `${cap(state.foe.name)} finds no opening.`);
    return;
  }
  state.hero.hp = Math.max(0, state.hero.hp - damage);
  addLog(state, "hit", `${cap(state.foe.name)} hits you for ${damage}.`);
  if (state.hero.hp === 0) {
    state.ending = "defeat";
    state.foe = null;
    addLog(state, "system", "The dark takes you. The lantern rolls away.");
  }
}

function foeDown(state) {
  const foe = state.foe;
  const room = state.room;
  state.foe = null;
  addLog(state, "good", `${cap(foe.name)} falls.`);
  if (room === "vault") {
    state.ending = "victory";
    addLog(state, "system", "The vault is still. You take the lantern from the Warden's hand.");
    return;
  }
  const gold = room === "gallery" ? 4 : 2;
  state.hero.gold += gold;
  addLog(state, "info", `You gather ${gold} gold.`);
}

/** The JSON the game master narrates from. `events` are exactly this beat's mechanical lines. */
export function beat(state, before, rawMove, options = {}) {
  const scene = sceneOf(state);
  const from = options.logFrom ?? before.logLen;
  return {
    ok: true,
    session: state.session,
    seed: state.seed,
    turn: state.turn,
    move: parseMove(rawMove),
    room: state.room,
    roomName: ROOMS[state.room]?.name ?? state.room,
    scene,
    phase: state.ending ? "ending" : state.foe ? "combat" : "explore",
    ending: state.ending,
    hero: { ...state.hero, items: [...state.hero.items] },
    foe: state.foe ? { ...state.foe } : null,
    events: state.log.slice(from).map((line) => line.text),
    delta: {
      hp: state.hero.hp - before.hp,
      focus: state.hero.focus - before.focus,
      gold: state.hero.gold - before.gold,
      foeHp: (state.foe?.hp ?? 0) - before.foeHp,
    },
  };
}

export function sceneOf(state) {
  if (state.ending) return state.ending;
  return ROOMS[state.room]?.scene ?? "threshold";
}

/* ---- the page ---- */

const esc = (value) =>
  String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);

/** A foe's stored name begins with "the"; a sentence and a card title do not. */
const cap = (value) => String(value).charAt(0).toUpperCase() + String(value).slice(1);

function put(html, key, value) {
  return html.split(`__${key}__`).join(value);
}

function statsHtml(state) {
  const { hp, maxHp, focus, gold } = state.hero;
  const percent = Math.max(0, Math.min(100, Math.round((hp / maxHp) * 100)));
  const low = hp <= 4 ? " low" : "";
  const pips = [0, 1, 2].map((index) => `<span class="pip${index < focus ? " on" : ""}"></span>`).join("");
  return (
    `<div class="stat"><span class="label">HP</span><span class="value">${hp} / ${maxHp}</span>` +
    `<div class="bar${low}" role="progressbar" aria-label="hit points" aria-valuenow="${hp}" aria-valuemin="0" aria-valuemax="${maxHp}"><i style="width:${percent}%"></i></div></div>` +
    `<div class="stat"><span class="label">Focus</span><span class="pips" aria-label="${focus} of 3">${pips}</span></div>` +
    `<div class="stat"><span class="label">Gold</span><span class="value">${gold}</span></div>`
  );
}

function foeHtml(state) {
  if (!state.foe) return "";
  const percent = Math.max(0, Math.min(100, Math.round((state.foe.hp / state.foe.maxHp) * 100)));
  return (
    `<section class="foe" aria-label="${esc(cap(state.foe.name))}">` +
    `<header><h2>${esc(cap(state.foe.name))}</h2><span class="value">${state.foe.hp} / ${state.foe.maxHp}</span></header>` +
    `<div class="bar foe" role="progressbar" aria-label="${esc(cap(state.foe.name))} hit points" aria-valuenow="${state.foe.hp}" aria-valuemin="0" aria-valuemax="${state.foe.maxHp}"><i style="width:${percent}%"></i></div>` +
    `<p>${esc(state.foe.line)}</p></section>`
  );
}

function logHtml(state) {
  return state.log
    .slice(-LOG_SHOW)
    .map((line) => `<li class="kind-${line.kind}">${esc(line.text)}</li>`)
    .join("");
}

function button(label, move, primary = false) {
  return `<button type="button" class="btn${primary ? " primary" : ""}" data-move="${esc(move)}">${esc(label)}</button>`;
}

function actionsHtml(state) {
  if (state.ending) return button("new game", "new game", true);
  if (state.foe) return [button("attack", "attack", true), button("guard", "guard"), button("search", "search"), button("flee", "flee")].join("");
  const room = ROOMS[state.room];
  const onward = room.next ? button(room.nextLabel, "onward", true) : "";
  return [button("search", "search"), button("rest", "rest"), onward, button("leave the vault", "leave")].join("");
}

function freeHtml(state) {
  if (state.ending) return "";
  return (
    `<div class="free"><label class="sr-only" for="free">describe your move</label>` +
    `<input id="free" type="text" maxlength="400" autocomplete="off" spellcheck="false" placeholder="or describe what you do…">` +
    `<button id="free-send" type="button" class="btn">send</button></div>`
  );
}

function roomTitle(state) {
  if (state.ending === "victory") return "The Lantern Is Yours";
  if (state.ending === "defeat") return "The Dark Takes You";
  if (state.ending === "escaped") return "You Leave the Vault";
  return ROOMS[state.room]?.name ?? "The Vault";
}

function sceneLabel(state) {
  return (
    {
      threshold: "A stair descending from a lit doorway",
      gallery: "Repeating arches and a pale shape in the dark",
      vault: "A round vault door and a brass figure",
      victory: "A raised lantern and a burst of light",
      defeat: "A fallen lantern in the dark",
      escaped: "An open door and a figure walking out",
    }[sceneOf(state)] ?? "The Lantern Vault"
  );
}

export function sceneSvg(scene) {
  const surface1 = "var(--aviary-surface-1,#1c1c1c)";
  const surface2 = "var(--aviary-surface-2,#242424)";
  const line = "var(--aviary-line,#333)";
  const accent = "var(--aviary-accent,#c9a227)";
  const muted = "var(--aviary-text-muted,#888)";
  const frames = {
    threshold: `
      <rect width="800" height="450" fill="${surface1}"/>
      <rect y="330" width="800" height="120" fill="${surface2}"/>
      <path d="M250 450 V180 Q400 50 550 180 V450 Z" fill="${surface2}" stroke="${line}" stroke-width="3"/>
      <path d="M290 450 V200 Q400 95 510 200 V450 Z" fill="${surface1}"/>
      <g opacity=".9"><circle cx="400" cy="300" r="86" fill="${accent}" opacity=".08"/><circle cx="400" cy="300" r="34" fill="${accent}" opacity=".16"/><circle cx="400" cy="300" r="10" fill="${accent}"/></g>
      <path d="M80 450 L210 330 M720 450 L590 330" stroke="${line}" stroke-width="2" opacity=".5"/>
      <path d="M0 408 H800 M0 366 H800" stroke="${line}" stroke-width="1" opacity=".35"/>
    `,
    gallery: `
      <rect width="800" height="450" fill="${surface1}"/>
      ${[80, 240, 560, 720].map((x) => `<path d="M${x} 450 V210 Q${x + 40} 140 ${x + 80} 210 V450 Z" fill="${surface2}" stroke="${line}" stroke-width="2" opacity=".8"/>`).join("")}
      <rect y="390" width="800" height="60" fill="${surface2}"/>
      <path d="M0 250 H800" stroke="${line}" stroke-width="1" opacity=".3"/>
      <g opacity=".85"><ellipse cx="410" cy="300" rx="52" ry="96" fill="#080b0e"/><ellipse cx="410" cy="270" rx="22" ry="30" fill="#0b0f13"/><circle cx="400" cy="262" r="3" fill="${accent}"/><circle cx="422" cy="262" r="3" fill="${accent}"/></g>
      <circle cx="410" cy="300" r="120" fill="${accent}" opacity=".04"/>
    `,
    vault: `
      <rect width="800" height="450" fill="${surface1}"/>
      <circle cx="420" cy="240" r="150" fill="${surface2}" stroke="${line}" stroke-width="4"/>
      <circle cx="420" cy="240" r="120" fill="${surface1}" stroke="${line}" stroke-width="2"/>
      ${[0, 60, 120, 180, 240, 300].map((a) => `<line x1="420" y1="240" x2="${420 + 120 * Math.cos((a * Math.PI) / 180)}" y2="${240 + 120 * Math.sin((a * Math.PI) / 180)}" stroke="${line}" stroke-width="2"/>`).join("")}
      <circle cx="420" cy="240" r="18" fill="${accent}"/>
      <g opacity=".9"><rect x="180" y="150" width="46" height="230" rx="18" fill="#0a0d10"/><circle cx="203" cy="140" r="26" fill="#0a0d10"/><circle cx="195" cy="136" r="3" fill="${accent}"/><circle cx="211" cy="136" r="3" fill="${accent}"/></g>
      <circle cx="203" cy="180" r="70" fill="${accent}" opacity=".05"/>
      <path d="M0 420 H800" stroke="${line}" stroke-width="1" opacity=".4"/>
    `,
    victory: `
      <rect width="800" height="450" fill="${surface1}"/>
      <circle cx="400" cy="220" r="210" fill="${accent}" opacity=".05"/>
      <circle cx="400" cy="220" r="130" fill="${accent}" opacity=".08"/>
      ${Array.from({ length: 12 }, (_, i) => { const a = (i * Math.PI) / 6; return `<line x1="${400 + 36 * Math.cos(a)}" y1="${220 + 36 * Math.sin(a)}" x2="${400 + 180 * Math.cos(a)}" y2="${220 + 180 * Math.sin(a)}" stroke="${accent}" stroke-width="2" opacity=".5"/>`; }).join("")}
      <circle cx="400" cy="220" r="26" fill="${accent}"/>
      <path d="M0 380 H800" stroke="${line}" stroke-width="1" opacity=".4"/>
      <path d="M340 380 Q400 320 460 380" fill="${surface2}" stroke="${line}" stroke-width="2"/>
    `,
    defeat: `
      <rect width="800" height="450" fill="${surface1}"/>
      <path d="M0 360 H800" stroke="${line}" stroke-width="1" opacity=".45"/>
      <ellipse cx="400" cy="372" rx="120" ry="10" fill="#000" opacity=".3"/>
      <g transform="rotate(-24 400 350)"><rect x="376" y="318" width="48" height="58" rx="10" fill="${surface2}" stroke="${line}" stroke-width="2"/><circle cx="400" cy="346" r="9" fill="${accent}" opacity=".55"/></g>
      <circle cx="366" cy="344" r="45" fill="${accent}" opacity=".04"/>
      <path d="M120 250 Q220 180 320 250 M480 250 Q580 180 680 250" stroke="${muted}" stroke-width="1" opacity=".3" fill="none"/>
    `,
    escaped: `
      <rect width="800" height="450" fill="${surface1}"/>
      <rect x="470" y="80" width="220" height="370" fill="${accent}" opacity=".12"/>
      <rect x="470" y="80" width="220" height="370" fill="none" stroke="${line}" stroke-width="3"/>
      <rect x="0" y="0" width="470" height="450" fill="${surface2}" opacity=".55"/>
      <path d="M390 450 Q402 300 418 260 Q430 300 444 450 Z" fill="#0a0d10"/>
      <circle cx="418" cy="240" r="18" fill="#0a0d10"/>
      <circle cx="418" cy="240" r="60" fill="${accent}" opacity=".05"/>
      <path d="M0 420 H800" stroke="${line}" stroke-width="1" opacity=".4"/>
    `,
  };
  return `<svg class="scene-img" viewBox="0 0 800 450" aria-hidden="true">${frames[scene] ?? frames.threshold}</svg>`;
}

function artHtml(state, art) {
  if (!art) return sceneSvg(sceneOf(state));
  const ext = extname(art.path).toLowerCase();
  const mime = ART_MIME[ext];
  if (!mime) throw new Error(`art: ${ext || "no extension"} is not a png, jpeg, webp, gif or svg`);
  const size = statSync(art.path).size;
  if (size > MAX_ART_BYTES) {
    throw new Error(`art is ${Math.round(size / 1024)} KiB; the page cap leaves room for at most ${MAX_ART_BYTES / 1024} KiB — downscale it`);
  }
  const data = art.bytes.toString("base64");
  return `<img class="scene-img" src="data:${mime};base64,${data}" alt="">`;
}

export function renderPage(state, template, art) {
  const room = roomTitle(state);
  const page = [
    ["ROOM", esc(room)],
    ["SCENE_LABEL", esc(sceneLabel(state))],
    ["TURN", String(state.turn)],
    ["ART", artHtml(state, art)],
    ["STATS", statsHtml(state)],
    ["FOE", foeHtml(state)],
    ["LOG", logHtml(state)],
    ["ACTIONS", actionsHtml(state)],
    ["FREE", freeHtml(state)],
  ].reduce((html, [key, value]) => put(html, key, value), template);
  const bytes = Buffer.byteLength(page);
  if (bytes > MAX_PAGE_BYTES) {
    throw new Error(
      `the page is ${Math.round(bytes / 1024)} KiB; a panel artifact is capped at ${MAX_PAGE_BYTES / 1024} KiB — downscale the art or drop --art`,
    );
  }
  return { html: page, bytes };
}

/* ---- files ---- */

function assertSession(session) {
  if (!session || !SESSION_RE.test(session) || session === "." || session === "..") {
    throw new Error("--session is required and must be a simple id (letters, digits, . _ : -)");
  }
}

function inside(root, path) {
  return path === root || path.startsWith(root + sep);
}

function workspaceOf(value) {
  const root = resolve(value ?? join(HERE, "..", ".."));
  return { root, real: realpathSync(root) };
}

function readArt(workspace, path) {
  if (!path) return undefined;
  const real = realpathSync(resolve(path));
  if (!inside(workspace.real, real)) throw new Error("--art must be a file inside the game's workspace");
  return { path: real, bytes: readFileSync(real) };
}

function statePath(workspace, session) {
  return join(workspace.root, "games", "rpg", "state", `${session}.json`);
}

function writeState(workspace, session, state) {
  const file = statePath(workspace, session);
  mkdirSync(join(file, ".."), { recursive: true });
  const temp = `${file}.tmp`;
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`);
  renameSync(temp, file);
}

function readState(workspace, session) {
  const file = statePath(workspace, session);
  if (!existsSync(file)) throw new Error(`no game state for ${session}; run "new" first`);
  const state = JSON.parse(readFileSync(file, "utf8"));
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("the state file is not an object");
  state.session = session;
  return state;
}

function writeArtifact(workspace, session, html) {
  const dir = join(workspace.root, "artifacts", session);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, ARTIFACT_NAME);
  writeFileSync(`${file}.tmp`, html);
  renameSync(`${file}.tmp`, file);
  // The marker makes the view surface by itself. Merge, never replace: a picture tab may be here too.
  const metaFile = join(dir, "meta.json");
  let meta = {};
  try {
    const parsed = JSON.parse(readFileSync(metaFile, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) meta = parsed;
  } catch {
    /* a missing or broken marker is replaced, not fatal */
  }
  meta[ARTIFACT_NAME] = { open: "auto", sessionId: session };
  writeFileSync(metaFile, JSON.stringify(meta));
  return file;
}

function summaryOf(state, artifact, bytes) {
  const scene = sceneOf(state);
  return {
    ok: true,
    session: state.session,
    seed: state.seed,
    turn: state.turn,
    room: state.room,
    roomName: ROOMS[state.room]?.name ?? state.room,
    scene,
    phase: state.ending ? "ending" : state.foe ? "combat" : "explore",
    ending: state.ending,
    hero: { ...state.hero, items: [...state.hero.items] },
    foe: state.foe ? { ...state.foe } : null,
    events: state.log.slice(-LOG_SHOW).map((line) => line.text),
    artifact,
    bytes,
  };
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value.startsWith("--")) {
      const key = value.slice(2);
      const next = argv[index + 1];
      if (next === undefined || next.startsWith("--")) throw new Error(`--${key} needs a value`);
      args[key] = next;
      index += 1;
    } else {
      args._.push(value);
    }
  }
  return args;
}

export function main(argv = process.argv.slice(2)) {
  const args = parseArgs(argv);
  const command = args._[0];
  assertSession(args.session);
  const workspace = workspaceOf(args.workspace);
  if (!existsSync(TEMPLATE_PATH)) throw new Error(`template not found at ${TEMPLATE_PATH}`);
  const template = readFileSync(TEMPLATE_PATH, "utf8");
  const art = readArt(workspace, args.art);

  if (command === "new") {
    const seed = args.seed === undefined ? Math.floor(Math.random() * 1_000_000_000) : Number(args.seed);
    const state = newGame(args.session, Number.isFinite(seed) ? seed : 1);
    const { html, bytes } = renderPage(state, template, art);
    writeState(workspace, args.session, state);
    const artifact = writeArtifact(workspace, args.session, html);
    return summaryOf(state, artifact, bytes);
  }

  if (command === "move") {
    if (args.move === undefined) throw new Error('move needs --move "<words>"');
    const state = readState(workspace, args.session);
    const beatOut = applyMove(state, args.move);
    const { html, bytes } = renderPage(state, template, art);
    writeState(workspace, args.session, state);
    const artifact = writeArtifact(workspace, args.session, html);
    return { ...beatOut, artifact, bytes };
  }

  if (command === "render") {
    const state = readState(workspace, args.session);
    const { html, bytes } = renderPage(state, template, art);
    const artifact = writeArtifact(workspace, args.session, html);
    return summaryOf(state, artifact, bytes);
  }

  throw new Error('usage: engine.mjs new|move|render --session <id> [--move "<words>"] [--art <file>] [--workspace <dir>]');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = main();
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(`lantern-vault: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
