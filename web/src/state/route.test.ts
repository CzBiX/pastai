import { expect, test } from "vitest";
import { sessionTab } from "./layout";
import { addsEntry, parsePath, tabPath, type View } from "./route";

const tab = (sessionId: string) => sessionTab("h", sessionId);

test("an address names its session", () => {
  expect(tabPath(tab("a"))).toBe("/h/h/session/a");
  const odd = sessionTab("h/1", "ä b?#%");
  expect(parsePath(tabPath(odd))).toEqual(odd);
  expect(parsePath("/h/h/session/a/")).toEqual(tab("a"));
});

test("other addresses name none", () => {
  expect(tabPath(undefined)).toBe("/");
  for (const path of ["/", "/h/h", "/h/h/session/", "/h/h/session/a/b", "/x/h/h/session/a", "/h/h/session/%E0%A4%A"])
    expect(parsePath(path)).toBeUndefined();
});

test("Back leads to sessions that were left, not to focus changes or closed ones", () => {
  const split: View = { tab: tab("a"), shown: [tabPath(tab("a")), tabPath(tab("b"))] };
  expect(addsEntry(tabPath(tab("c")), split, true)).toBe(true);
  expect(addsEntry(tabPath(tab("b")), split, true)).toBe(false);
  expect(addsEntry(tabPath(tab("c")), split, false)).toBe(false);
  expect(addsEntry(tabPath(tab("c")), undefined, true)).toBe(false);
});
