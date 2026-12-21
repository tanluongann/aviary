// Fuzzy search for the command palette. A term matches when its characters appear in order anywhere
// in a field ("stg" finds "Open settings"), not only as a contiguous substring. Matches near the
// start of a word, inside a contiguous run, or exact field matches score higher; fields have weights
// so a label hit outranks the same hit buried in keywords. Multi-word queries require every term to
// match one of an item's fields.

export interface FuzzyField {
  text: string;
  /** label > tags > detail > keywords; defaults to 1 */
  weight?: number;
}

const BOUNDARY = /[\s\-_./·:#,()[\]{|]/;

function isBoundary(text: string, index: number): boolean {
  return index === 0 || BOUNDARY.test(text[index - 1] ?? "");
}

/**
 * Score one term against one string, or undefined when the term is not a subsequence of the text.
 * Contiguous substring matches are preferred (with word-boundary and whole-field bonuses); remaining
 * matches score a greedy subsequence with bonuses for adjacent characters and penalties for gaps.
 */
export function fuzzyScore(term: string, text: string): number | undefined {
  const t = term.trim().toLowerCase();
  const raw = text.toLowerCase();
  if (!t) return 0;
  if (!raw || t.length > raw.length) return undefined;

  let substring: number | undefined;
  let from = 0;
  while (from <= raw.length - t.length) {
    const index = raw.indexOf(t, from);
    if (index < 0) break;
    let score = 100 + t.length * 3;
    if (index === 0) score += 45;
    else if (isBoundary(raw, index)) score += 28;
    if (raw.length === t.length) score += 60;
    score -= Math.min(raw.length, 160) * 0.12;
    score -= index * 0.08;
    if (substring === undefined || score > substring) substring = score;
    from = index + 1;
  }
  if (substring !== undefined) return substring;

  let termIndex = 0;
  let previous = -2;
  let first = -1;
  let streak = 0;
  let score = 0;
  for (let index = 0; index < raw.length && termIndex < t.length; index += 1) {
    if (raw[index] !== t[termIndex]) continue;
    if (first < 0) first = index;
    if (index === previous + 1) {
      streak += 1;
      score += 22 + Math.min(streak, 6) * 2;
    } else {
      streak = 0;
      score += 10;
      if (previous >= 0) score -= Math.min(index - previous - 1, 20) * 1.1;
    }
    if (isBoundary(raw, index)) score += 18;
    previous = index;
    termIndex += 1;
  }
  if (termIndex < t.length) return undefined;
  score -= first * 0.5;
  score -= Math.min(raw.length, 200) * 0.08;
  return score;
}

/** The best weighted score for a term across an item's fields. */
export function fuzzyFieldsScore(term: string, fields: FuzzyField[]): number | undefined {
  let best: number | undefined;
  for (const field of fields) {
    const text = field.text?.trim();
    if (!text) continue;
    const score = fuzzyScore(term, text);
    if (score === undefined) continue;
    const weighted = score * (field.weight ?? 1);
    if (best === undefined || weighted > best) best = weighted;
  }
  return best;
}

/** Every whitespace-separated term must fuzzy-match some field; scores add across terms. */
export function fuzzyQueryScore(query: string, fields: FuzzyField[]): number | undefined {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return 0;
  let total = 0;
  for (const term of terms) {
    const score = fuzzyFieldsScore(term, fields);
    if (score === undefined) return undefined;
    total += score;
  }
  return total;
}
