import { expect, test } from "vitest";
import { type PatchLine, parsePatch } from "./patch";

const show = (lines: PatchLine[]) => lines.map(line => `${line.kind} ${line.old} ${line.new} ${line.text}`);

test("a patch is read with the line numbers of both sides", () => {
  const patch = [
    "diff --git a/a b/a",
    "index 1..2 100644",
    "--- a/a",
    "+++ b/a",
    "@@ -1,3 +1,3 @@",
    " one",
    // Content that looks like a header.
    "--- two",
    "+++ 2",
    "",
    "@@ -10 +10,2 @@ function f() {",
    " ten",
    "+eleven\r",
    "\\ No newline at end of file",
    "",
  ].join("\n");
  expect(show(parsePatch(patch))).toEqual([
    "hunk 1 1 ",
    "context 1 1 one",
    "removed 2 0 -- two",
    "added 0 2 ++ 2",
    "context 3 3 ",
    "hunk 10 10 function f() {",
    "context 10 10 ten",
    "added 0 11 eleven",
    "note 0 0 No newline at end of file",
  ]);
});

test("new, deleted and merely chmodded files", () => {
  expect(
    show(parsePatch("diff --git a/a b/a\nnew file mode 100644\n--- /dev/null\n+++ b/a\n@@ -0,0 +1 @@\n+x\n")),
  ).toEqual(["hunk 0 1 ", "added 0 1 x"]);
  expect(show(parsePatch("--- a/a\n+++ /dev/null\n@@ -1 +0,0 @@\n-x\n"))).toEqual(["hunk 1 0 ", "removed 1 0 x"]);
  expect(show(parsePatch("diff --git a/a b/a\nold mode 100644\nnew mode 100755\n"))).toEqual([
    "note 0 0 Mode changed from 100644 to 100755",
  ]);
  expect(parsePatch("")).toEqual([]);
});

test("a patch cut off in a hunk keeps what it has", () => {
  expect(show(parsePatch("@@ -0,0 +1,100 @@\n+a\n+b\n")).slice(0, 3)).toEqual([
    "hunk 0 1 ",
    "added 0 1 a",
    "added 0 2 b",
  ]);
});
