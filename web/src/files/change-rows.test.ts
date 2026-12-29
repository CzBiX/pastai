import { expect, test } from "vitest";
import type { GitChange, GitStatus } from "../protocol.gen";
import { changeRows } from "./change-rows";

const change = (path: string): GitChange => ({ path, kind: "modified" });
const status = (rest: Partial<GitStatus>): GitStatus => ({
  repository: true,
  base: "head",
  changes: [change("a"), change("b")],
  total: 2,
  ...rest,
});
const keys = (of: GitStatus) => changeRows(of).map(row => row.key);

test("everything is unstaged while nothing is staged", () => {
  expect(keys(status({}))).toEqual(["unstaged", "unstaged:a", "unstaged:b"]);
});

test("a file staged in part is listed twice", () => {
  const rows = changeRows(
    status({
      staged: { changes: [change("a")], total: 1 },
      unstaged: { changes: [change("a"), change("b")], total: 2 },
    }),
  );
  expect(rows.map(row => row.key)).toEqual(["staged", "staged:a", "unstaged", "unstaged:a", "unstaged:b"]);
  expect(rows.flatMap(row => (row.kind === "change" && row.partial ? [row.key] : []))).toEqual([
    "staged:a",
    "unstaged:a",
  ]);
});

test("a part without changes has no heading", () => {
  const rows = keys(status({ staged: { changes: [change("a")], total: 1 }, unstaged: { changes: [], total: 0 } }));
  expect(rows).toEqual(["staged", "staged:a"]);
});

test("changes since the default branch are one list without parts", () => {
  expect(keys(status({ base: "branch", total: 5 }))).toEqual([":a", ":b", "/more"]);
});
