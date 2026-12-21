// Transcript paging at the bridge: the harness still sends its bounded window, but the window is
// sliced into conversation pages here, so every client (including one on an older plugin) gets a
// small newest page first. A page keeps at most `limit` user/assistant messages plus the tool rows
// that belong to them; older pages continue from the oldest kept item's seq.

export const MESSAGE_PAGE = 20;

const seqOf = (id) => {
  const match = /^[a-z]+-(\d+)$/i.exec(String(id ?? ""));
  return match ? Number(match[1]) : undefined;
};

export function pageByMessages(items, limit = MESSAGE_PAGE) {
  if (!Array.isArray(items) || items.length === 0) return { items: [], trimmed: false };
  let count = 0;
  let start = items.length;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const role = items[index]?.role;
    if (role === "user" || role === "assistant") {
      count += 1;
      if (count > limit) {
        // the dropped message's trailing tool rows belong to it, not to the first kept message
        let next = index + 1;
        while (next < items.length && items[next]?.role !== "user" && items[next]?.role !== "assistant") next += 1;
        start = next;
        break;
      }
    }
    start = index;
  }
  const page = items.slice(start);
  const seqs = page.map((item) => seqOf(item?.id)).filter((value) => Number.isFinite(value));
  return {
    items: page,
    trimmed: start > 0,
    ...(seqs.length ? { cursor: String(Math.min(...seqs)) } : {}),
  };
}
