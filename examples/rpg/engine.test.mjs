// The engine is deterministic and file-shaped, so most of it can be tested without a browser: rules
// from (seed, turn), the rendered page's escaping and opt-in marker, the artifact cap, and the files a
// real call writes. Run with: node --test examples/rpg/engine.test.mjs

import { strict as assert } from "node:assert";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { applyMove, main, newGame, parseMove, renderPage, sceneOf } from "./engine.mjs";

const template = readFileSync(new URL("./template.html", import.meta.url), "utf8");
const ws = () => mkdtempSync(join(tmpdir(), "lantern-vault-"));
const high = () => 0.999;
const low = () => 0;

test("the move parser reads the table's verbs", () => {
  assert.equal(parseMove("attack"), "attack");
  assert.equal(parseMove("I attack the shade"), "attack");
  assert.equal(parseMove("guard"), "guard");
  assert.equal(parseMove("rest"), "guard");
  assert.equal(parseMove("search the room"), "search");
  assert.equal(parseMove("flee"), "flee");
  assert.equal(parseMove("leave"), "flee");
  assert.equal(parseMove("onward"), "onward");
  assert.equal(parseMove("new game"), "new");
  assert.equal(parseMove("I try to pry the door"), "improvise");
});

test("a fresh game starts at the threshold, before any turn", () => {
  const state = newGame("s-1", 42);
  assert.equal(state.turn, 0);
  assert.equal(state.room, "threshold");
  assert.equal(state.ending, null);
  assert.equal(sceneOf(state), "threshold");
});

test("onward reveals the gallery and its shade", () => {
  const state = newGame("s-1", 42);
  applyMove(state, "onward");
  assert.equal(state.room, "gallery");
  assert.equal(state.foe.name, "the Pale Shade");
  assert.equal(sceneOf(state), "gallery");
});

test("an attack can clear a room, and the next attack is not a kill", () => {
  const state = newGame("s-1", 42);
  applyMove(state, "onward");
  const beat = applyMove(state, "attack", high);
  assert.equal(state.foe, null);
  assert.equal(beat.phase, "explore");
  assert.ok(state.hero.gold >= 4);
  assert.ok(beat.events.some((line) => line.includes("falls")));
});

test("the Warden's fall ends the run in victory", () => {
  const state = newGame("s-1", 42);
  state.room = "vault";
  state.foe = { name: "the Lantern Warden", hp: 1, maxHp: 9, min: 2, max: 4, line: "A brass hand closes on the chain." };
  const beat = applyMove(state, "attack", high);
  assert.equal(state.ending, "victory");
  assert.equal(beat.ending, "victory");
  assert.equal(sceneOf(state), "victory");
});

test("a guarded blow can still end in defeat", () => {
  const state = newGame("s-1", 42);
  state.room = "vault";
  state.hero.hp = 1;
  state.foe = { name: "the Lantern Warden", hp: 9, maxHp: 9, min: 5, max: 5, line: "A brass hand closes on the chain." };
  applyMove(state, "guard", low);
  assert.equal(state.hero.hp, 0);
  assert.equal(state.ending, "defeat");
});

test("a new game is a reset, not a delta on the old story", () => {
  const state = newGame("s-1", 42);
  applyMove(state, "onward");
  applyMove(state, "flee", low);
  const beat = applyMove(state, "new game");
  assert.equal(state.turn, 0);
  assert.equal(state.room, "threshold");
  assert.equal(beat.turn, 0);
  assert.deepEqual(beat.delta, { hp: 0, focus: 0, gold: 0, foeHp: 0 });
});

test("the page opts into aviary-input, fills every slot and escapes the log", () => {
  const state = newGame("s-1", 42);
  applyMove(state, "I shout </script><img src=x onerror=alert(1)>", high);
  const { html, bytes } = renderPage(state, template, undefined);
  assert.ok(bytes > 0);
  assert.match(html, /<meta name="aviary-input" content="1">/);
  assert.match(html, /aviaryContent/);
  assert.doesNotMatch(html, /__[A-Z_]+__/);
  assert.match(html, /&lt;\/script&gt;/);
  assert.doesNotMatch(html, /<img src=x onerror/);
});

test("the artifact cap is a refusal, not a truncated page", () => {
  const state = newGame("s-1", 42);
  const huge = `${"x".repeat(300 * 1024)}__ART__`;
  assert.throws(() => renderPage(state, huge, undefined), /capped at 256 KiB/);
});

test("main writes state, artifact and the auto-open marker in the workspace", () => {
  const dir = ws();
  const created = main(["new", "--session", "t-1", "--workspace", dir, "--seed", "7"]);
  assert.equal(created.turn, 0);
  assert.ok(existsSync(join(dir, "games", "rpg", "state", "t-1.json")));
  const artifact = join(dir, "artifacts", "t-1", "game.html");
  assert.ok(existsSync(artifact));
  const meta = JSON.parse(readFileSync(join(dir, "artifacts", "t-1", "meta.json"), "utf8"));
  assert.deepEqual(meta["game.html"], { open: "auto", sessionId: "t-1" });

  const moved = main(["move", "--session", "t-1", "--workspace", dir, "--move", "search"]);
  assert.equal(moved.turn, 1);
  assert.match(readFileSync(artifact, "utf8"), /You: search/);
});

test("art must live inside the workspace and fit the page", () => {
  const dir = ws();
  main(["new", "--session", "t-1", "--workspace", dir]);
  const outside = join(tmpdir(), `lantern-art-${Date.now()}.svg`);
  writeFileSync(outside, "<svg xmlns='http://www.w3.org/2000/svg'/>");
  assert.throws(
    () => main(["render", "--session", "t-1", "--workspace", dir, "--art", outside]),
    /inside the game's workspace/,
  );

  const big = join(dir, "big.png");
  writeFileSync(big, Buffer.alloc(200 * 1024));
  assert.throws(
    () => main(["render", "--session", "t-1", "--workspace", dir, "--art", big]),
    /at most 160 KiB/,
  );
});

test("a move needs a state file and a non-empty line", () => {
  const dir = ws();
  assert.throws(() => main(["move", "--session", "missing", "--workspace", dir, "--move", "search"]), /run "new" first/);
  main(["new", "--session", "t-1", "--workspace", dir]);
  assert.throws(() => main(["move", "--session", "t-1", "--workspace", dir, "--move", "   "]), /move is empty/);
});
