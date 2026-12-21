/** What a runtime event asks the bridge to push: which session, and what kind of notice it is. */
export interface PushNotice {
  sessionId: string;
  /** The turn or task failed; this is its message. */
  failure?: string;
  /** A background task finished or failed. */
  task?: true;
  /** A line the agent sent a person on purpose. */
  message?: true;
}

export function noticeFor(event: string, data: unknown): PushNotice | undefined;
