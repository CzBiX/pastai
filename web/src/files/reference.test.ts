import { expect, test } from "vitest";
import { parsePatch } from "./patch";
import { codeReference, selectPatch } from "./reference";

const code = (text: string, from = 1, to = from) => ({ from, to, code: () => text });

test("a reference has the path as the session sees it, and the lines", () => {
  expect(codeReference("/w", "/w/src/a.ts", code("x", 3, 5))).toBe("`src/a.ts:3-5`\n```ts\nx\n```\n");
  expect(codeReference("/w/src", "/w/src/a.ts", code("x", 3))).toBe("`a.ts:3`\n```ts\nx\n```\n");
  expect(codeReference("/w/web", "/w/src/.env", code("x"))).toBe("`../src/.env:1`\n```\nx\n```\n");
  expect(codeReference("/w", "/w/a`b.md", code("x"))).toMatch(/^a`b\.md:1\n/);
});

test("of a large selection only the place is given", () => {
  expect(codeReference("/w", "/w/a.ts", code("x".repeat(50_001), 1, 9))).toBe("`a.ts:1-9`\n");
});

test("the fence is longer than any in the code", () => {
  expect(codeReference("/w", "/w/a.md", code("```js\n1\n```"))).toContain("\n````md\n```js\n1\n```\n````\n");
  expect(codeReference("/w", "/w/a.md", code("`````"))).toContain("\n``````md\n");
  expect(codeReference("/w", "/w/a.md", code("a `b` c"))).toContain("\n```md\n");
});

test("lines of a diff are numbered as in the new file, or the old one when all are removed", () => {
  const lines = parsePatch("@@ -4,3 +4,3 @@\n a\n-b\n-c\n+B\n+C\n@@ -20 +20 @@\n-x\n+y");
  const select = (from: number, to: number) => {
    const { code: text, ...rest } = selectPatch(lines, from, to)!;
    return { ...rest, code: text() };
  };
  expect(select(0, 1)).toEqual({ from: 4, to: 4, code: "a" });
  expect(select(1, 4)).toEqual({ from: 4, to: 5, diff: true, code: " a\n-b\n-c\n+B" });
  expect(select(2, 3)).toEqual({ from: 5, to: 6, removed: true, code: "b\nc" });
  expect(select(4, 5)).toEqual({ from: 5, to: 6, code: "B\nC" });
  expect(selectPatch(lines, 0, 0)).toBeUndefined();
});
