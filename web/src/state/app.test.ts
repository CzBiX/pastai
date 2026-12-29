import { flush } from "solid-js";
import { expect, test } from "vitest";
import { closeTab, keepTab, openFile, wasReplaced } from "./app";
import { fileTab } from "./layout";

const tab = (path: string) => fileTab("h", "/w", path);

test("a file whose preview another one replaced can be gone back to, a closed one not", () => {
  openFile("h", "/w", "a.ts");
  openFile("h", "/w", "b.ts", "diff");
  flush();
  expect(wasReplaced(tab("a.ts"))).toBe(true);
  keepTab(tab("b.ts"));
  expect(wasReplaced(tab("a.ts"))).toBe(true);
  openFile("h", "/w", "a.ts");
  flush();
  closeTab(tab("a.ts"));
  expect(wasReplaced(tab("a.ts"))).toBe(false);
});
