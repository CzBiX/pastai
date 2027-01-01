import { expect, test } from "vitest";
import { markChanged } from "./intraline";
import type { PatchLine } from "./patch";

const line = (kind: PatchLine["kind"], text: string, at: number): PatchLine => ({ kind, text, old: at, new: at });

const marked = (before: string, after: string) => {
  const old = line("removed", before, 1);
  const now = line("added", after, 1);
  const marks = markChanged([old, now]);
  return [old, now].map(item => marks.get(item)?.map(([from, to]) => item.text.slice(from, to)) ?? []);
};

test("only the words that differ are marked", () => {
  expect(marked("const count = items.length;", "const count = values.length;")).toEqual([["items"], ["values"]]);
  expect(marked("foo(a, b);", "foo(a, c);")).toEqual([["b"], ["c"]]);
});

test("lines that are not alike stay without marks", () => {
  expect(marked("return 1;", "x = compute(y)")).toEqual([[], []]);
  expect(marked("a   = 1", "a = 1")).toEqual([[], []]);
});

test("lines are paired in order when their counts differ", () => {
  const removed = [line("removed", "let a = 1;", 1), line("removed", "let b = 2;", 2)];
  const added = [line("added", "let a = 10;", 1), line("added", "let extra = 0;", 2), line("added", "let b = 20;", 3)];
  const marks = markChanged([...removed, ...added]);
  const parts = (item: PatchLine) => marks.get(item)?.map(([from, to]) => item.text.slice(from, to)) ?? [];
  expect(removed.map(parts)).toEqual([["1"], ["2"]]);
  expect(added.map(parts)).toEqual([["10"], [], ["20"]]);
});

test("blocks separated by context are independent", () => {
  const first = line("removed", "one = 1", 1);
  const second = line("removed", "two = 2", 3);
  const firstNew = line("added", "one = 10", 1);
  const secondNew = line("added", "two = 20", 3);
  const marks = markChanged([first, firstNew, line("context", "same", 2), second, secondNew]);
  const parts = (item: PatchLine) => marks.get(item)?.map(([from, to]) => item.text.slice(from, to)) ?? [];
  expect([first, firstNew, second, secondNew].map(parts)).toEqual([["1"], ["10"], ["2"], ["20"]]);
});
