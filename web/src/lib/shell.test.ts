import { expect, test } from "vitest";
import { shellDraft } from "./shell";

test("a draft that starts with ! is a shell command", () => {
  expect(shellDraft("!ls -l")).toEqual({ command: "ls -l", excluded: false });
  expect(shellDraft(" !! a\nb\n")).toEqual({ command: "a\nb", excluded: true });
  expect(shellDraft("!!!x")).toEqual({ command: "!x", excluded: true });
  expect(shellDraft("!")).toEqual({ command: "", excluded: false });
  expect(shellDraft("Hi! !ls")).toBeUndefined();
  expect(shellDraft("")).toBeUndefined();
});
