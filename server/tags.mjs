// Agent tags are shared metadata the agent owns: its plugin reads a small file in its home, and the
// agent can write the same file with its own tools (docs/AGENT-TAGS.md). The bridge only validates
// what a plugin says and what a human sends — it never reads the agent's machine.
//
// Types for this module live in tags.d.mts, so the frontend's tsc can import it in tests.

export const MAX_TAGS = 12;
export const MAX_TAG_CHARS = 24;
/** A tag is one token: a letter or digit first, then letters, digits, dot, underscore or hyphen. */
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,23}$/u;

/** A leading `#` is a search sigil, not part of the tag. */
export const cleanTag = (value) => (typeof value === "string" ? value.trim().replace(/^#+/, "").trim() : "");

/** What is wrong with one tag, if anything. The message is shown to the person editing. */
export const tagProblem = (value) => {
  const tag = cleanTag(value);
  if (!tag) return "a tag cannot be empty";
  if (tag.length > MAX_TAG_CHARS) return `a tag is at most ${MAX_TAG_CHARS} characters`;
  if (!TAG.test(tag)) return "a tag uses letters, numbers and . _ - only";
  return undefined;
};

/**
 * Reading a file or an answer: drop what is not a tag rather than failing the whole list (an agent
 * may have hand-edited its file), dedupe case-insensitively keeping the first spelling, cap at 12.
 * Accepts a bare list or the `{tags}` envelope.
 */
export function normaliseTags(input) {
  const list = Array.isArray(input) ? input : Array.isArray(input?.tags) ? input.tags : [];
  const out = [];
  const seen = new Set();
  for (const value of list) {
    const tag = cleanTag(value);
    if (tagProblem(tag)) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
    if (out.length === MAX_TAGS) break;
  }
  return out;
}

/**
 * Writing: strict. A human's save gets the first reason, so the editor can say what to fix; an agent
 * writing the file directly gets the same treatment on its next read (invalid entries are dropped).
 */
export function validateTags(input) {
  if (!Array.isArray(input)) return { error: "tags must be a list" };
  const tags = [];
  const seen = new Set();
  for (const value of input) {
    const problem = tagProblem(value);
    if (problem) return { error: problem };
    const tag = cleanTag(value);
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(tag);
  }
  if (tags.length > MAX_TAGS) return { error: `${MAX_TAGS} tags at most` };
  return { tags };
}
