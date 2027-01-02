// The token rule, enforced rather than promised: colour literals may exist only in tokens.css.
// This is the test that keeps "no hardcoded colours" true after I stop looking (DESIGN.md).

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..", "src");
const ALLOWED = new Set(["tokens.css"]);
const COLOUR = /(#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(|\boklch\()/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

const files = walk(ROOT).filter((f) => /\.(css|tsx?|ts)$/.test(f) && !f.endsWith(".test.ts"));

describe("theme tokens", () => {
  it("defines the semantic tokens the components rely on", () => {
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    for (const name of [
      "--surface-0", "--surface-1", "--surface-2", "--surface-3",
      "--border", "--border-strong", "--border-luminosity", "--scroll-thumb",
      "--guide", "--guide-active",
      "--text", "--text-muted", "--text-faint",
      "--accent", "--warn", "--danger", "--text-working", "--private",
      "--text-thinking", "--text-new", "--new-dot", "--text-focusing",
      "--text-unread", "--unread-dot",
      "--tint-accent", "--tint-warn", "--tint-danger", "--tint-working",
      "--tint-thinking", "--tint-new", "--tint-unread", "--tint-focusing",
      "--tint-agent", "--tint-human",
      "--space-1", "--space-6", "--radius-md", "--text-md", "--text-xl",
      "--focus-ring", "--shadow-pop", "--tap",
    ]) {
      expect(tokens, `missing token ${name}`).toContain(`${name}:`);
    }
  });

  it("gives agent and human participant pills fixed, distinct category colours", () => {
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    expect(tokens).toContain("--tint-agent: color-mix(in oklab, var(--text-new)");
    expect(tokens).toContain("--tint-human: color-mix(in oklab, var(--text-lane)");
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).toContain(".admin-badge.is-agent { background: var(--tint-agent); color: var(--text-new); }");
    expect(css).toContain(".admin-badge.is-human { background: var(--tint-human); color: var(--text-lane); }");
    expect(css).toContain(".admin-badge.is-admin { background: var(--tint-danger); color: var(--danger); }");
    expect(css).toMatch(/\.admin-mark \{[^}]*background: var\(--danger\)/);
  });

  it("uses the modern faces, and reserves mono for code", () => {
    // 2026-12-07: the UI face is Inter (the public fallback for OpenAI Sans) and mono is code only.
    // The mono meta on every rail row was the terminal tell; this pins the fix, not just the imports.
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    expect(tokens).toMatch(/--font-sans:\s*"Inter Variable"/);
    expect(tokens).toMatch(/--font-mono:\s*"Geist Mono Variable"/);
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    for (const selector of [".rt-kind", ".item-model", ".meter-label", ".model-chip .chip"]) {
      const rule = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
      expect(rule, `${selector} is a label read in the UI face`).not.toContain("font-family");
    }
  });

  it("uses three surface steps, and lets the rail share the card", () => {
    // 2026-12-09: page / card / hover. The rail is chrome on the same card tone as the headers, the
    // session cards and the inputs; the old fourth step (#363636) made the composer and the hovers a
    // lighter grey than everything around them. surface-3 remains as an alias for content documents.
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    expect(tokens).toContain("--surface-3: var(--surface-2)");
    expect(tokens).toContain("--surface-rail: var(--surface-1)");
    expect(tokens).not.toMatch(/--surface-3:\s*#/);
    expect(tokens).not.toMatch(/--surface-rail:\s*#/);
  });

  it("keeps the chat header a standard surface; the hue shades cards and words only", () => {
    // 2026-12-08: the standard band in the chat and the content panel must match; a tinted header
    // made them two shades for no semantic reason
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    const tinted = tokens.split(".chat-theme.is-tinted").slice(1).join("");
    expect(tinted).not.toContain("--chat-head:");
    expect(tinted).toContain("--chat-bubble: color-mix");
  });

  it("contains no colour literal outside tokens.css", () => {
    const offenders = files
      .filter((f) => !ALLOWED.has(f.split("/").pop() ?? ""))
      .filter((f) => COLOUR.test(readFileSync(f, "utf8")))
      .map((f) => relative(join(ROOT, ".."), f));
    expect(offenders, "colour literals belong in src/tokens.css").toEqual([]);
  });

  it("declares the avatar palette on the element that carries the hue", () => {
    // A custom property's var() is substituted where the property is DECLARED. Hoisting these back to
    // :root makes every avatar resolve --avatar-hue to the fallback — all of them the same colour.
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    const avatarBlock = tokens.match(/\.avatar\s*\{([\s\S]*?)\}/)?.[1] ?? "";
    for (const name of ["--avatar-bg", "--avatar-ink"]) {
      expect(avatarBlock, `${name} must be declared on .avatar, not :root`).toContain(`${name}:`);
      expect(tokens.slice(0, tokens.indexOf(".avatar {")), `${name} must not be declared on :root`).not.toContain(`${name}:`);
    }
    expect(avatarBlock).toContain("var(--avatar-hue");
  });

  it("styles every rule from a token (spot-check the component stylesheet)", () => {
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}/);
    // every colour-bearing property must reference a var(); width/zero values are not colours
    const colourProps = css.match(/(?:^|\s)(?:color|background|border(?:-[a-z]+)?|box-shadow|caret-color|scrollbar-color)\s*:\s*([^;]+);/g) ?? [];
    const hardcoded = colourProps.filter((rule) => COLOUR.test(rule) && !rule.includes("var(--"));
    expect(hardcoded).toEqual([]);
  });

  it("draws every border from the one border token", () => {
    // 2026-12-10: one luminosity for every edge. A field, a popover and a column seam all use --border;
    // the tree's active thread is a state, not an edge, and keeps its own token.
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    const borders = css.match(/border(?:-[a-z]+)?\s*:\s*[^;]+;/g) ?? [];
    for (const rule of borders.filter((line) => line.includes("solid"))) {
      expect(rule, "a border must use the universal edge token").toMatch(
        /var\(--(border|border-strong|guide|guide-active)\)/,
      );
    }
    // no component reaches for the legacy line names, which exist only for the content contract
    expect(css).not.toContain("var(--line)");
    expect(css).not.toContain("var(--line-strong)");
    expect(css).not.toContain("var(--hairline)");
  });

  it("colours the two facts the tree exists to surface, so a rewrite cannot lose them silently", () => {
    // `.attention` and `.overdue` lost their rules in a stylesheet rewrite (eec2b94) and every test
    // stayed green, because jsdom does not apply the cascade: "wants a human" and "late" rendered plain.
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).toMatch(/\.attention\s*\{\s*color:\s*var\(--warn\);\s*\}/);
    expect(css).toMatch(/\.overdue\s*\{\s*color:\s*var\(--danger\);\s*\}/);
  });

  it("marks a chat with something new: a heavier title, a sunset count or point, and the decision count as its own pill", () => {
    // the same reason as above: jsdom applies no cascade, so these are read from the stylesheet
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).toMatch(/\.row-title\.is-unread,\s*\.agent-session-title\.is-unread\s*\{\s*font-weight:\s*600;\s*\}/);
    // the mark takes the meta line's second column, and only on a row that has one
    expect(css).toMatch(/\.row-body\.has-unread \.row-sub\s*\{\s*grid-column:\s*1 \/ 2;\s*\}/);
    expect(css).toMatch(/\.unread\s*\{[^}]*border-radius:\s*var\(--radius-pill\);[^}]*background:\s*var\(--tint-unread\);[^}]*color:\s*var\(--text-unread\);/);
    // the pill is the meta line's own height, so an unread row is as tall as any other
    expect(css).toMatch(/\.unread-count\s*\{[^}]*height:\s*16px;/);
    expect(css).toMatch(/\.unread-dot\s*\{[^}]*background:\s*var\(--unread-dot\);/);
    // two numbers on an agent row read as one pair: new (sunset) beside waiting (amber)
    expect(css).toMatch(/\.badge\s*\{[^}]*border-radius:\s*var\(--radius-pill\);[^}]*background:\s*var\(--tint-warn\);/);
  });

  it("uses the V mark's sunset hue for the default accent without touching fixed status colours", () => {
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    expect(tokens).toMatch(/--sunset-hue:\s*44;/);
    expect(tokens).toMatch(/--accent:\s*oklch\(0\.86 0\.12 var\(--accent-hue, var\(--sunset-hue\)\)\);/);
    expect(tokens).toMatch(/--text-unread:\s*oklch\(0\.86 0\.1 var\(--sunset-hue\)\);/);
    expect(tokens).toMatch(/--unread-dot:\s*oklch\(0\.86 0\.12 var\(--sunset-hue\)\);/);
    // fixed status meanings stay mint/cyan/amber/rose
    expect(tokens).toMatch(/--text-thinking:\s*oklch\(0\.86 0\.1 165\);/);
    expect(tokens).toMatch(/--text-new:\s*oklch\(0\.86 0\.1 165\);/);
    expect(tokens).toMatch(/--text-working:\s*#89cfe4;/);
    expect(tokens).toMatch(/--warn:\s*#ff9a52;/);
    expect(tokens).toMatch(/--danger:\s*#ff9494;/);
  });

  it("keeps status and new-message colours fixed, independent of the user accent hue", () => {
    const tokens = readFileSync(join(ROOT, "tokens.css"), "utf8");
    // These meaning tokens must never resolve through --accent / --accent-hue.
    for (const name of [
      "--text-focusing", "--text-thinking", "--tint-thinking", "--tint-focusing",
      "--text-working", "--tint-working", "--text-new", "--tint-new", "--new-dot",
      "--text-unread", "--tint-unread", "--unread-dot",
    ]) {
      const value = tokens.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1] ?? "";
      expect(value, `${name} must not follow the user accent`).not.toMatch(/--accent/);
    }
    // the light scheme fixes its own dark-on-paper mint/sunset values for the same meanings
    expect(tokens).toMatch(/:root\[data-theme="light"\][\s\S]*--text-thinking:/);
    expect(tokens).toMatch(/:root\[data-theme="light"\][\s\S]*--new-dot:/);
    expect(tokens).toMatch(/:root\[data-theme="light"\][\s\S]*--text-unread:/);
    expect(tokens).toMatch(/:root\[data-theme="light"\][\s\S]*--unread-dot:/);

    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).toMatch(/\.status-badge\.is-focusing\s*\{\s*color:\s*var\(--text-focusing\);\s*background:\s*var\(--tint-focusing\);\s*\}/);
    expect(css).toMatch(/\.status-badge\.is-running\s*\{\s*color:\s*var\(--text-thinking\);\s*background:\s*var\(--tint-thinking\);\s*\}/);
    expect(css).toMatch(/\.status-badge\.is-working\s*\{\s*color:\s*var\(--text-working\);\s*background:\s*var\(--tint-working\);\s*\}/);
    expect(css).toMatch(/\.dot-on\s*\{\s*color:\s*var\(--new-dot\);\s*\}/);
    expect(css).toMatch(/\.thinking-dots span\s*\{[^}]*background:\s*var\(--text-thinking\);/);
    expect(css).toMatch(/\.progress-ring-fill\s*\{\s*stroke:\s*var\(--chat-accent,\s*var\(--text-working\)\);/);
    // the user accent mechanism still governs interactive accent surfaces
    expect(tokens).toMatch(/--tint-accent:\s*color-mix\(in oklab, var\(--accent\)/);
  });

  it("draws the content tab strip as the standard pill strip", () => {
    // 2026-12-29: tabs follow the ZCode/Codex document-tab pattern — a 14 px medium title with a
    // 16 px glyph, a filled active pill, and the close control only on the active/hovered/focused tab.
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).toMatch(/\.content-tab-btn\s*\{[^}]*font-size:\s*var\(--text-md\)/);
    expect(css).toMatch(/\.content-tab-btn\s*\{[^}]*font-weight:\s*500/);
    expect(css).toMatch(/\.content-tab-close\s*\{[^}]*opacity:\s*0;/);
    expect(css).toMatch(/\.content-tab\.is-active \.content-tab-close/);
    expect(css).toMatch(/\.content-tab:not\(\.is-active\):hover/);
    // selecting a tab never changes its width: there is one ceiling for both states
    expect(css).not.toMatch(/\.content-tab\.is-active\s*\{[^}]*max-width/);
  });

  it("renders a transcript table as hairlines in its own scroll box", () => {
    const css = readFileSync(join(ROOT, "styles.css"), "utf8");
    expect(css).toMatch(/\.bubble-md \.md-table-wrap\s*\{[^}]*overflow-x:\s*auto;/);
    expect(css).toMatch(/\.bubble-md \.md-table\s*\{[^}]*border-collapse:\s*collapse;/);
    expect(css).toMatch(/\.bubble-md \.md-table th\s*\{[^}]*border-bottom:\s*1px solid var\(--border-strong\);/);
  });

  it("keeps agent tags as words with a quiet control, and a refusal in rose", () => {
    const css = readFileSync(join(ROOT, "tags.css"), "utf8");
    expect(css).toMatch(/\.agent-tags\s*\{[^}]*display:\s*flex;[^}]*flex-wrap:\s*wrap;/);
    expect(css).toMatch(/\.agent-tag-remove\s*\{[^}]*width:\s*16px;[^}]*height:\s*16px;/);
    expect(css).toMatch(/\.agent-tag-error\s*\{[^}]*color:\s*var\(--danger\);/);
  });
});
