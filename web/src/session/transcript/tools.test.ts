import { expect, test } from "vitest";
import type { Block } from "../../protocol.gen";
import { summarize } from "./tools";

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
