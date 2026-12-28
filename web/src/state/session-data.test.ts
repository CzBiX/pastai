import { expect, test } from "vitest";
import type { Item, SessionEvent, Snapshot } from "../protocol.gen";
import { applyEvent, applySnapshot, emptySession, prependPage } from "./session-data";

const item = (id: string, extra: Partial<Item> = {}): Item => ({ id, kind: "assistant", time: 0, ...extra });
const snapshot = (seq: number, items: Item[]): Snapshot => ({
  cursor: { epoch: "e", seq },
  page: { items, hasMore: true },
  state: { title: "", cwd: "/", status: "working", queue: { steering: [], followUp: [] } },
});

function session() {
  const data = emptySession();
  applySnapshot(data, snapshot(5, [item("b", { toolCallId: "t1" })]));
  let seq = 5;
  const send = (event: Omit<SessionEvent, "sessionId" | "seq">) =>
    applyEvent(data, { sessionId: "s", seq: ++seq, ...event });
  return { data, send };
}

test("events before the snapshot or seen already change nothing", () => {
  const fresh = emptySession();
  expect(applyEvent(fresh, { sessionId: "s", seq: 9, type: "items", items: [item("x")] })).toBe(true);
  expect(fresh.items).toEqual([]);
  const { data } = session();
  expect(applyEvent(data, { sessionId: "s", seq: 5, type: "items", items: [item("x")] })).toBe(true);
  expect(data.items).toHaveLength(1);
});

test("a gap is reported and nothing is applied", () => {
  const { data } = session();
  expect(applyEvent(data, { sessionId: "s", seq: 7, type: "items", items: [item("x")] })).toBe(false);
  expect(data.items).toHaveLength(1);
  expect(data.cursor?.seq).toBe(5);
});

test("a message streams and becomes an item", () => {
  const { data, send } = session();
  send({ type: "live", live: { id: "l", time: 0, blocks: [] } });
  send({ type: "block", index: 1, block: { type: "text", text: "a" } });
  send({ type: "delta", index: 1, text: "b" });
  expect(data.live?.blocks.map(block => block.text)).toEqual([undefined, "ab"]);
  send({ type: "items", items: [item("c")] });
  send({ type: "live" });
  expect(data.live).toBeNull();
  expect(data.items.map(entry => entry.id)).toEqual(["b", "c"]);
});

test("tool runs, requests and paging", () => {
  const { data, send } = session();
  send({ type: "tool", tool: { toolCallId: "t2", toolName: "bash", startedAt: 1 } });
  send({ type: "request", request: { id: "r", kind: "confirm" } });
  send({ type: "request_done", requestId: "r" });
  expect(data.requests).toEqual([]);
  expect(Object.keys(data.tools)).toEqual(["t2"]);
  send({ type: "tool_end", requestId: "t2" });
  expect(data.tools).toEqual({});
  prependPage(data, { items: [item("a", { toolCallId: "t0" })], hasMore: false });
  expect(data.items.map(entry => entry.id)).toEqual(["a", "b"]);
  expect(Object.keys(data.results).sort()).toEqual(["t0", "t1"]);
  expect(data.hasMore).toBe(false);
});
