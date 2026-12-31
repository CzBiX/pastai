import { expect, test } from "vitest";
import type { Block, WaitedJob } from "../../protocol.gen";
import { groupTitle, summarize, toolFiles, waitedLabel } from "./tools";

const call = (toolName: string, args?: Record<string, unknown>): Block => ({ type: "tool", toolName, args });

test("a summary counts files once and other calls each", () => {
  expect(
    summarize([
      { type: "thinking", text: "x" },
      call("edit", { input: "[a.ts#12AB]\nCUT 1\n[b.ts#34CD]\nCUT 1" }),
      call("write", { path: "a.ts" }),
      call("read", { path: "c.ts:1-20" }),
      call("read", { path: "c.ts:raw:30-40" }),
      call("bash"),
      call("bash"),
      call("grep"),
      call("todo"),
    ]),
  ).toBe("Edited 2 files, ran 2 commands, read 1 file, searched 1 time, and used 1 other tool");
});

test("calls still being written count, and few kinds read as a sentence", () => {
  expect(summarize([call("write"), call("write"), call("bash")])).toBe("Edited 2 files and ran 1 command");
  expect(summarize([call("todo"), call("eval")])).toBe("Used 2 tools");
});

test("a group with one call is named by its intent, or else the call", () => {
  const thought: Block = { type: "thinking", text: "x" };
  const title = (...blocks: Block[]) => groupTitle([thought, ...blocks], "/w");
  const intended = { ...call("bash", { command: "ls" }), intent: "Listing files" };
  expect(title(intended)).toBe("Listing files");
  expect(title({ type: "tool", toolName: "bash", text: '{"i":"Listing files","comm' })).toBe("Listing files");
  expect(title(call("read", { path: "/w/a.ts" }))).toBe("Read a.ts");
  expect(title(call("wait"))).toBe("Wait");
  expect(title(intended, thought, call("bash"))).toBe("Ran 2 commands");
});

test("the files of a call can be opened, at the lines it is about", () => {
  expect(toolFiles("read", { path: "a/b.ts:raw:30-40" })).toEqual([{ path: "a/b.ts", line: 30 }]);
  expect(toolFiles("read", { path: "a.ts:-60" })).toEqual([{ path: "a.ts" }]);
  expect(toolFiles("write", { path: "/w/a.ts", content: "x" })).toEqual([{ path: "/w/a.ts" }]);
  expect(toolFiles("edit", { input: "[a.ts#12AB]\nCUT 1\n[b.ts#34CD]\nCUT 1\n[a.ts#12AB]" })).toEqual([
    { path: "a.ts" },
    { path: "b.ts" },
  ]);
  for (const path of ["local://plan.md", "https://example.com/a", ""]) expect(toolFiles("read", { path })).toEqual([]);
  expect(toolFiles("bash", { path: "a" })).toEqual([]);
});

test("a wait names what still runs or what ended it, by its purpose or else its command", () => {
  const job = (id: string, more: Partial<WaitedJob>): WaitedJob => ({ id, kind: "bash", status: "running", ...more });
  const done = job("a", { status: "completed", title: "Linting" });
  const tests = job("b", { command: "go test \\\n  ./..." });
  expect(waitedLabel([done, tests], false)).toEqual({ text: "go test \\ ./...", command: true, more: 1 });
  expect(waitedLabel([tests, done], true)).toEqual({ text: "Linting", command: false, more: 1 });
  expect(waitedLabel([tests], true)?.text).toBe("go test \\ ./...");
  expect(waitedLabel([job("Docs", { kind: "task" })], false)).toEqual({ text: "Docs", command: false, more: 0 });
  expect(waitedLabel([], false)).toBeUndefined();
  const services = [{ name: "web" }, { name: "api" }];
  expect(waitedLabel([], false, services)).toEqual({ text: "service web", command: false, more: 1 });
  expect(waitedLabel([tests], false, services)?.text).toBe("go test \\ ./...");
});
