export class A2AProtocolError extends Error {
  jsonrpcCode: number;
  constructor(message: string, code?: number);
}
export function buildAgentCard(input: {
  agentId: string;
  agentName?: string;
  publicUrl: string;
  description?: string;
  skills?: Array<string | { id?: string; name?: string; description?: string; tags?: string[] }>;
}): Record<string, unknown>;
export function decodeStandardSend(
  params: unknown,
  options?: { peerId?: string },
): { body: Record<string, unknown>; messageId: string; contextId?: string };
export function taskOf(detail: Record<string, unknown>, request?: Record<string, unknown>): Record<string, unknown>;
