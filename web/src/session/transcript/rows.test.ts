import { expect, test } from "vitest";
import type { Block, Item, ItemKind } from "../../protocol.gen";
import { buildParts, buildRows, lastCall, sameRow, shownBlocks } from "./rows";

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

test("a turn ends with its last reply or tool call, also when that has no row", () => {
  const reply = (startedAt: number, blocks?: Block[]): Item => {
    const said = item(`m${time}`, "assistant");
    return { ...said, blocks: blocks ?? said.blocks!, turn: { startedAt, endedAt: said.time } };
  };
  const ends = (...items: Item[]) =>
    buildRows(items, undefined, undefined).flatMap(({ end }) => (end ? [[end.turn, end.endedAt]] : []));
  const first = reply(1);
  const silent = reply(1, []);
  expect(ends(first, silent)).toEqual([[silent.turn, silent.time]]);
  const call = reply(1);
  const result = item("r", "tool_result");
  const next = reply(2);
  expect(ends(call, result, item("n", "custom"), item("u", "user"), next, item("s", "shell"))).toEqual([
    [call.turn, result.time],
    [next.turn, next.time],
  ]);
});

test("a fork at an item without a row is shown at the next one, or the last", () => {
  const branches = ["r", "r2"];
  const result = { ...item("r", "tool_result"), branches };
  const user = { ...item("u", "user"), branches: ["u", "u2"] };
  const forks = (items: Item[]) => buildRows(items, undefined, undefined).map(row => row.forks.map(fork => fork.id));
  expect(forks([user, item("a", "assistant"), result, item("b", "assistant")])).toEqual([["u"], [], ["r"]]);
  expect(forks([user, item("a", "assistant"), result])).toEqual([["u"], ["r"]]);
});

const message = (id: string, ...types: Block["type"][]): Item => ({
  ...item(id, "assistant"),
  blocks: types.map((type, index) => (type === "tool" ? { type, toolCallId: `${id}${index}` } : { type, text: "x" })),
});
const rowsOf = (items: Item[], known?: Set<string>) => buildRows(items, undefined, undefined, known);
const partsOf = (items: Item[]) =>
  rowsOf(items).map(row =>
    buildParts(row.messages, ({ item }) => shownBlocks(item?.blocks)).map(part =>
      part.map(piece => piece.block.type).join("+"),
    ),
  );

test("tool calls of several messages are one part until the agent says something", () => {
  const items = [
    message("a", "thinking", "text", "tool"),
    item("r", "tool_result"),
    message("b", "thinking", "tool", "tool"),
    message("c", "tool", "text"),
    message("d", "tool"),
  ];
  expect(partsOf(items)).toEqual([["thinking", "text", "tool+thinking+tool+tool+tool", "text"], ["tool"]]);
  expect(lastCall(rowsOf(items))).toBe("d0");
});

test("the last tool call counts until a message follows it", () => {
  const call = message("a", "tool");
  const last = (...after: Item[]) => lastCall(rowsOf([call, ...after]));
  expect(last()).toBe("a0");
  expect(last(item("r", "tool_result"), message("b", "thinking"))).toBe("a0");
  expect(last(message("b", "tool"))).toBe("b0");
  expect(last(message("b", "text"))).toBeUndefined();
  expect(last(message("b", "thinking", "text"))).toBeUndefined();
  expect(last(message("b", "text", "tool"))).toBe("b1");
  expect(last(item("u", "user"))).toBeUndefined();
  expect(lastCall(rowsOf([message("c", "tool", "text")]))).toBeUndefined();

  const streamed = (...types: Block["type"][]) => {
    const { time, blocks } = message("l", ...types);
    return lastCall(buildRows([call], { id: "l", time, blocks: blocks! }, undefined), blocks);
  };
  expect(streamed("thinking")).toBe("a0");
  expect(streamed("thinking", "text")).toBeUndefined();
  expect(streamed("text", "tool")).toBe("l1");
});

test("tool calls stay apart across turns, notes, failures and branches", () => {
  const calls = (...between: Item[]) => rowsOf([message("a", "tool"), ...between, message("b", "tool")]).length;
  expect(calls()).toBe(1);
  expect(calls(item("u", "user"))).toBe(3);
  expect(calls(item("n", "custom"))).toBe(3);
  expect(calls({ ...message("x", "tool"), error: "failed" })).toBe(2);
  expect(calls({ ...item("r", "tool_result"), branches: ["r", "r2"] })).toBe(2);
});

test("a streamed message joins the tool calls before it, and stays there when it is recorded", () => {
  const before = message("a", "tool");
  const next = message("b", "thinking", "tool");
  const streamed = buildRows([before], { id: "l", time: next.time, blocks: next.blocks! }, undefined);
  expect(streamed).toHaveLength(1);
  expect(streamed[0]!.item).toBeUndefined();
  const recorded = rowsOf([before, next]);
  expect(recorded.map(row => row.key)).toEqual(streamed.map(row => row.key));
  expect(recorded[0]!.messages.map(({ key }) => key)).toEqual(streamed[0]!.messages.map(({ key }) => key));
});

test("a row keeps its key when older messages join it", () => {
  const older = message("a", "tool");
  const newer = message("b", "tool");
  const known = new Set(rowsOf([newer]).map(row => row.key));
  expect(rowsOf([older, newer], known).map(row => row.key)).toEqual([...known]);
});

test("attached files belong to the message of the user before them", () => {
  const user = item("u", "user");
  const files = item("f", "files");
  const shown = (items: Item[], known?: Set<string>) =>
    rowsOf(items, known).map(row => [row.key, row.item!.id, row.files.map(({ id }) => id)]);
  expect(shown([user, item("n", "custom"), files])).toEqual([
    ["u", "u", ["f"]],
    ["n", "n", []],
  ]);
  // The message is not loaded yet, and then is.
  expect(shown([files])).toEqual([["f", "f", []]]);
  expect(shown([user, files], new Set(["f"]))).toEqual([["f", "u", ["f"]]]);
  expect(rowsOf([user, item("a", "assistant"), files]).map(row => row.files.length)).toEqual([0, 0, 0]);
});

test("what the agent says between tool calls is interim once a reply follows, and stays so", () => {
  const interim = (...items: Item[]) =>
    rowsOf(items).flatMap(row => row.messages.filter(({ interim }) => interim).map(({ item }) => item!.id));
  const step = message("a", "text", "tool");
  const reply = message("b", "text");
  expect(interim(step)).toEqual([]);
  expect(interim(step, message("c", "text", "tool"), reply)).toEqual(["a", "c"]);
  // Woken by a background task: the reply before stays one, and the new steps wait for theirs.
  const woken = [step, reply, item("n", "custom"), message("d", "text", "tool")];
  expect(interim(...woken)).toEqual(["a"]);
  expect(interim(...woken, message("e", "text"))).toEqual(["a", "d"]);

  const live = { id: "l", time: reply.time, blocks: reply.blocks! };
  expect(buildRows([step], live, undefined)[0]!.messages[0]!.interim).toBe(false);
  expect(sameRow(rowsOf([step])[0]!, rowsOf([step, reply])[0]!)).toBe(false);
});

test("a turn without a reply has nothing interim", () => {
  const interim = (...items: Item[]) => rowsOf(items).some(row => row.messages.some(message => message.interim));
  const step = message("a", "text", "tool");
  expect(interim(step, { ...message("b", "text"), stopReason: "aborted" })).toBe(false);
  expect(interim(step, { ...message("b", "text"), error: "failed" })).toBe(false);
  expect(interim(step, message("b", "thinking"))).toBe(false);
  expect(interim(step, item("u", "user"), message("b", "text"))).toBe(false);
});
