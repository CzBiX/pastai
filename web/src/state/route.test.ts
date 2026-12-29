import { expect, test } from "vitest";
import { fileTab, sessionTab, terminalTab } from "./layout";
import { addsEntry, parsePath, tabPath, type View } from "./route";

const tab = (sessionId: string) => sessionTab("h", sessionId);

test("an address names its terminal", () => {
  expect(tabPath(terminalTab("h", "a", "/dir"))).toBe("/h/h/terminal/a");
  expect(parsePath("/h/h/terminal/a")).toEqual(terminalTab("h", "a"));
});

test("an address names its session", () => {
  expect(tabPath(tab("a"))).toBe("/h/h/session/a");
  const odd = sessionTab("h/1", "ä b?#%");
  expect(parsePath(tabPath(odd))).toEqual(odd);
  expect(parsePath("/h/h/session/a/")).toEqual(tab("a"));
});

test("an address names a file with its directory", () => {
  const file = fileTab("h/1", "/w ä", "a&b/c #1?%.ts");
  const path = tabPath(file);
  expect(parsePath(path)).toEqual(file);
  // Browsers write the query back as it was given.
  const url = new URL(path, "http://x");
  expect(url.pathname + url.search).toBe(path);
  expect(tabPath(fileTab("h", "/w", "a.ts", "diff"))).toBe(tabPath(fileTab("h", "/w", "a.ts")));
  for (const bad of [
    "/h/h/file",
    "/h/h/file?cwd=/w",
    "/h/h/file?path=a",
    "/h/h/file?cwd=w&path=a",
    "/h/h/file/x?cwd=/w&path=a",
  ])
    expect(parsePath(bad)).toBeUndefined();
});

test("other addresses name none", () => {
  expect(tabPath(undefined)).toBe("/");
  for (const path of [
    "/",
    "/h/h",
    "/h/h/session/",
    "/h/h/session/a/b",
    "/x/h/h/session/a",
    "/h/h/other/a",
    "/h/h/session/%E0%A4%A",
  ])
    expect(parsePath(path)).toBeUndefined();
});

test("Back leads to sessions that were left, not to focus changes or closed ones", () => {
  const split: View = { tab: tab("a"), shown: [tabPath(tab("a")), tabPath(tab("b"))] };
  expect(addsEntry(tabPath(tab("c")), split, true)).toBe(true);
  expect(addsEntry(tabPath(tab("b")), split, true)).toBe(false);
  expect(addsEntry(tabPath(tab("c")), split, false)).toBe(false);
  expect(addsEntry(tabPath(tab("c")), undefined, true)).toBe(false);
});
