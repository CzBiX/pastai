import { expect, test } from "vitest";
import { countLabel } from "./work";

const list = (...states: ("running" | "pending" | "completed" | "failed")[]) => states.map(status => ({ status }));

test("a list is named by what runs, or by all of it once nothing does", () => {
  expect(countLabel(list("completed", "running", "pending"), "subagent")).toBe("2 subagents running");
  expect(countLabel(list("failed", "running"), "background task")).toBe("1 background task running");
  expect(countLabel(list("completed", "failed"), "subagent")).toBe("2 subagents");
});
