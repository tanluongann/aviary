// @vitest-environment node
import { describe, expect, it } from "vitest";
import { pageByMessages } from "../server/page.mjs";

type Item = { id: string; role: string; text?: string; tool?: { name: string } };
const message = (seq: number, role: "user" | "assistant"): Item => ({
  id: `${role === "assistant" ? "a" : "u"}-${seq}`,
  role,
  text: `m${seq}`,
});
const tool = (seq: number): Item => ({ id: `tr-${seq}`, role: "tool", text: "", tool: { name: "bash" } });

describe("transcript page by message", () => {
  it("keeps the newest 20 messages and the tool rows that belong to them", () => {
    const items: Item[] = [];
    for (let index = 0; index < 25; index += 1) {
      items.push(message(index * 2, index % 2 === 0 ? "user" : "assistant"));
      if (index === 4) items.push(tool(index * 2 + 1));
    }
    const page = pageByMessages(items, 20);
    expect(page.trimmed).toBe(true);
    expect(page.items.filter((item: Item) => item.role !== "tool")).toHaveLength(20);
    expect(page.items[0].id).toBe("a-10"); // the oldest five (indices 0–4) are dropped
    expect(page.items.some((item: Item) => item.id === "tr-9")).toBe(false); // a tool before the page is gone too
    expect(page.cursor).toBe("10");
  });

  it("returns a short session whole and still names its oldest seq", () => {
    const page = pageByMessages([message(2, "user"), message(4, "assistant"), tool(5)], 20);
    expect(page.trimmed).toBe(false);
    expect(page.items).toHaveLength(3);
    expect(page.cursor).toBe("2");
  });
});
