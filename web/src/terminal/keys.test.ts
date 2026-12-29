import { expect, test } from "vitest";
import { inputKind, keySequence, withCtrl } from "./keys";

test("Ctrl turns characters into control codes and leaves other text alone", () => {
  expect(["c", "C", "[", "\\", " ", "/", "?"].map(withCtrl)).toEqual([
    "\x03",
    "\x03",
    "\x1b",
    "\x1c",
    "\0",
    "\x1f",
    "\x7f",
  ]);
  for (const text of ["", "cd", "中", "1", "\r", "\x1b[A"]) expect(withCtrl(text)).toBe(text);
});

test("arrows follow the cursor key mode, unless Ctrl is held", () => {
  expect(keySequence("ArrowUp", false, false)).toBe("\x1b[A");
  expect(keySequence("ArrowLeft", false, true)).toBe("\x1bOD");
  expect(keySequence("ArrowRight", true, true)).toBe("\x1b[1;5C");
  expect(keySequence("Tab", true, true)).toBe("\t");
});

test("focus reports and answers do not count as typing, and replayed queries are not answered", () => {
  expect(inputKind("\x1b[O", false, false)).toBe("said");
  // Typed or moved to while old output is still shown.
  expect(inputKind("\x1b[I", false, true)).toBe("said");
  expect(inputKind("a", false, true)).toBe("typed");
  expect(inputKind("\x1b[A", false, false)).toBe("typed");
  expect(inputKind("\x1b[?1;2c", true, false)).toBe("said");
  expect(inputKind("\x1b[?1;2c", true, true)).toBeUndefined();
});
