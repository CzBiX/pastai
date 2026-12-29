import { expect, test } from "vitest";
import type { FileEntry } from "../protocol.gen";
import { treeRows, type TreeState } from "./tree";

const entry = (name: string, kind: FileEntry["kind"] = "file"): FileEntry => ({ name, kind });
const show = (tree: TreeState) =>
  treeRows(tree, "/w").map(row => `${"  ".repeat(row.depth)}${row.entry?.name ?? `(${row.note})`}`);

test("only open directories are listed, each with its state", () => {
  const tree: TreeState = {
    listings: {
      "/w": {
        entries: [entry("a", "directory"), entry("b", "directory"), entry("c", "directory"), entry("d")],
        truncated: true,
      },
      "/w/a": { entries: [entry("inner", "directory"), entry("x")], truncated: false },
      "/w/a/inner": { entries: [entry("hidden")], truncated: false },
      "/w/b": { entries: [], truncated: false },
    },
    expanded: { "/w/a": true, "/w/b": true, "/w/c": true, "/w/d": true },
  };
  expect(show(tree)).toEqual([
    "a",
    "  inner",
    "  x",
    "b",
    "  (Empty)",
    "c",
    "  (Loading…)",
    "d",
    "(More entries are not shown)",
  ]);
  expect(show({ listings: { "/w": { entries: [], truncated: false, error: "No" } }, expanded: {} })).toEqual(["(No)"]);
});
