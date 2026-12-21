// The editor's copy of the tag rules, so a tag can be added and shown before the bridge answers.
// The bridge and both plugins validate again — this side is for immediate feedback, never trust.
// Keep the constants and messages in step with server/tags.mjs; tests/tags.test.ts compares them.

export const MAX_TAGS = 12;
export const MAX_TAG_CHARS = 24;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,23}$/u;

export const cleanTag = (value: string): string => value.trim().replace(/^#+/, "").trim();

export function tagProblem(value: string): string | undefined {
  const tag = cleanTag(value);
  if (!tag) return "a tag cannot be empty";
  if (tag.length > MAX_TAG_CHARS) return `a tag is at most ${MAX_TAG_CHARS} characters`;
  if (!TAG.test(tag)) return "a tag uses letters, numbers and . _ - only";
  return undefined;
}

/** What the bridge sent, defensively: drop what is not a tag, dedupe case-insensitively, cap. */
export function normaliseTags(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of input) {
    if (typeof value !== "string") continue;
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

/** One input line → tags. Spaces and commas separate; the first bad token is reported. */
export function addTags(current: string[], text: string): { tags: string[]; error?: string } {
  const parts = text.split(/[\s,]+/).map(cleanTag).filter(Boolean);
  if (parts.length === 0) return { tags: current, error: "type a tag" };
  for (const part of parts) {
    const problem = tagProblem(part);
    if (problem) return { tags: current, error: problem };
  }
  const next = [...current];
  const seen = new Set(next.map((tag) => tag.toLowerCase()));
  for (const part of parts) {
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    next.push(part);
  }
  if (next.length > MAX_TAGS) return { tags: current, error: `${MAX_TAGS} tags at most` };
  return { tags: next };
}
