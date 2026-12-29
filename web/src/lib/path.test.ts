import { expect, test } from "vitest";
import { insidePath, joinPath, relativePath } from "./path";

test("paths join, and lead from one to the other", () => {
  expect(joinPath("/a/b", "../c/./d")).toBe("/a/c/d");
  expect(joinPath("/a/b", "/c//d/")).toBe("/c/d");
  expect(joinPath("/", "a")).toBe("/a");
  expect(relativePath("/a/b", "/a/b/c/d")).toBe("c/d");
  expect(relativePath("/a/b", "/a/bc/d")).toBe("../bc/d");
  expect(relativePath("/", "/a")).toBe("a");
  expect(relativePath("/a", "/a")).toBe(".");
});

test("a directory with a longer name is not inside", () => {
  expect(insidePath("/a/b", "/a/bc")).toBe(false);
  expect(insidePath("/a/b", "/a/b/c")).toBe(true);
  expect(insidePath("/", "/a")).toBe(true);
});
