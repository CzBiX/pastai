import { expect, test } from "vitest";
import { inputKind, keySequence, withCtrl, withModifiers } from "./keys";

const NONE = { ctrl: false, alt: false };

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
  expect(withModifiers("b", { ctrl: false, alt: true })).toBe("\x1bb");
  expect(withModifiers("c", { ctrl: true, alt: true })).toBe("\x1b\x03");
});

test("arrows follow the cursor key mode, unless a modifier is held", () => {
  expect(keySequence("ArrowUp", NONE, false)).toBe("\x1b[A");
  expect(keySequence("ArrowLeft", NONE, true)).toBe("\x1bOD");
  expect(keySequence("ArrowRight", { ctrl: true, alt: false }, true)).toBe("\x1b[1;5C");
  expect(keySequence("ArrowDown", { ctrl: true, alt: true }, false)).toBe("\x1b[1;7B");
  expect(keySequence("Tab", { ctrl: true, alt: false }, true)).toBe("\t");
  expect(keySequence("Tab", { ctrl: false, alt: true }, true)).toBe("\x1b\t");
  expect(keySequence("Escape", { ctrl: false, alt: true }, false)).toBe("\x1b\x1b");
});

test("Home, End and page keys use the cursor key mode and modifiers", () => {
  expect(keySequence("Home", NONE, false)).toBe("\x1b[H");
  expect(keySequence("End", NONE, true)).toBe("\x1bOF");
  expect(keySequence("Home", { ctrl: true, alt: false }, true)).toBe("\x1b[1;5H");
  expect(keySequence("End", { ctrl: false, alt: true }, false)).toBe("\x1b[1;3F");
  expect(keySequence("PageUp", NONE, false)).toBe("\x1b[5~");
  expect(keySequence("PageDown", { ctrl: false, alt: true }, false)).toBe("\x1b[6;3~");
  expect(keySequence("PageUp", { ctrl: true, alt: true }, true)).toBe("\x1b[5;7~");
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
