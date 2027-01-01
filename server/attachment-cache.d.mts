// Types for the pure attachment cache rules, so tests can import them without a build step.

export const ATTACHMENT_TYPES_BY_EXT: Record<string, string>;
export function attachmentMimeOfName(name: unknown): string | undefined;
export function isInlineAttachmentMime(mime: unknown): boolean;
export function attachmentCacheIds(
  agentId: string,
  sessionId: string,
  attachmentId: string,
): { cacheKey: string; objectId: string; legacyId: string };
export function reusableLegacyAttachment<T extends { mime?: string } | undefined>(file: T): T | undefined;
export function bridgeAttachmentUrl(agentId: string, sessionId: string, attachmentId: string): string;
export function bridgeEventAttachments<T>(agentId: string, event: string, data: T): T;
