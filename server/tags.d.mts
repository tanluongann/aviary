export const MAX_TAGS: number;
export const MAX_TAG_CHARS: number;
export function cleanTag(value: unknown): string;
export function tagProblem(value: unknown): string | undefined;
export function normaliseTags(input: unknown): string[];
export function validateTags(input: unknown): { tags: string[] } | { error: string };
