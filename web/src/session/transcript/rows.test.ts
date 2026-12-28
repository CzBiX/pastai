import { expect, test } from "vitest";
import type { Item, ItemKind } from "../../protocol.gen";
import { buildRows } from "./rows";

let time = 0;
const item = (id: string, kind: ItemKind, text = "x"): Item => ({
  id,
  kind,
  time: ++time,
  blocks: [{ type: "text", text }],
});
const keys = (items: Item[], ...rest: [Parameters<typeof buildRows>[1]?, string?]) =>
  buildRows(items, rest[0], rest[1]).map(row => row.item?.id ?? "live");

test("the streamed message and its item share one row", () => {
  const done = item("a", "assistant");
  const live = { id: "l", time: done.time, blocks: [] };
  const [streamed] = buildRows([], live, undefined);
  const both = buildRows([done], live, undefined);
  expect(both).toHaveLength(1);
  expect(both[0]!.key).toBe(streamed!.key);
  expect(both[0]!.item).toBe(done);
});

test("messages of the same millisecond keep separate rows", () => {
  const a = item("a", "assistant");
  const rows = buildRows([a, { ...a, id: "b" }], undefined, undefined);
  expect(new Set(rows.map(row => row.key)).size).toBe(2);
});

test("a clear hides what is before it until it is revealed", () => {
  const items = [item("u1", "user"), item("c1", "clear"), item("u2", "user"), item("c2", "clear"), item("u3", "user")];
  expect(keys(items)).toEqual(["c2", "u3"]);
  expect(keys(items, undefined, "c2")).toEqual(["u1", "c1", "u2", "c2", "u3"]);
  expect(keys([...items, item("c3", "clear")], undefined, "c2")).toEqual(["c3"]);
});

test("a turn starts and ends once, across tool results and notes", () => {
  const items = [
    item("u", "user"),
    item("a1", "assistant"),
    item("r", "tool_result"),
    item("n", "custom"),
    { ...item("a2", "assistant"), blocks: [{ type: "tool" as const, toolCallId: "t" }] },
    { ...item("empty", "assistant"), blocks: [] },
    item("u2", "user"),
    item("a3", "assistant"),
  ];
  const rows = buildRows(items, undefined, undefined);
  expect(rows.map(row => row.item!.id)).toEqual(["u", "a1", "n", "a2", "u2", "a3"]);
  expect(rows.filter(row => row.first).map(row => row.item!.id)).toEqual(["a1", "a3"]);
  expect(rows.filter(row => row.last).map(row => [row.item!.id, row.answer?.id])).toEqual([
    ["a2", "a1"],
    ["a3", "a3"],
  ]);
  expect(rows.filter(row => row.latest).map(row => row.item!.id)).toEqual(["a3"]);
});
