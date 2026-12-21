// Which runtime events ask for a push, and what the notice says. Pure: the bridge's observer turns an
// event into this, and the sender turns it into a notification for the people who read the agent.
//
// Three events do: a turn that ended, a background task that finished or failed, and a line the agent
// sent a person on purpose (a say carrying `notify`). A line said mid-turn is for whoever has the window
// open — it is not a notice.

/**
 * @param {string} event the event name on the runtime channel
 * @param {any} data its payload
 * @returns {{ sessionId: string, failure?: string, task?: true, message?: true } | undefined}
 */
export function noticeFor(event, data) {
  if (!data || typeof data !== "object") return undefined;
  const sessionId = typeof data.sessionId === "string" ? data.sessionId : "";
  if (!sessionId) return undefined;
  if (event === "aviary/say") return data.notify === true ? { sessionId, message: true } : undefined;
  if (event === "turn/end") {
    const reason = data.event?.data?.reason;
    const failure =
      reason?.kind === "error" && typeof reason.error?.message === "string" && reason.error.message.trim()
        ? reason.error.message.trim()
        : undefined;
    return { sessionId, ...(failure ? { failure } : {}) };
  }
  if (event === "aviary/progress") {
    const task = data.task;
    if (!task || (task.state !== "done" && task.state !== "failed")) return undefined;
    return { sessionId, task: true, ...(task.state === "failed" ? { failure: String(task.label || "A task failed") } : {}) };
  }
  return undefined;
}
