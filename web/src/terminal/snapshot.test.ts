import { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
import { bufferText } from "./snapshot";
import { WidthAddon } from "./width";

async function textAt(output: string, row: number) {
  const terminal = new Terminal({ allowProposedApi: true, cols: 5, rows: 3, scrollback: 10 });
  terminal.loadAddon(new WidthAddon());
  await new Promise<void>(resolve => terminal.write(output, resolve));
  return bufferText(terminal.buffer.active, row);
}

test("joins wrapped lines and splits where the line of the row starts", async () => {
  // Rows: one / abcde / fghij / kl / two
  expect(await textAt("one\r\nabcdefghijkl\r\ntwo", 2)).toEqual({
    before: "one\n",
    after: "abcdefghijkl\ntwo",
    startRow: 1,
  });
});

test("keeps spaces at a wrap, but not at the end of a line", async () => {
  expect((await textAt("abcd efg  \r\n\r\nx", 0)).after).toBe("abcd efg\n\nx");
});

test("adds nothing where a wide character did not fit", async () => {
  expect((await textAt("中文字符", 0)).after).toBe("中文字符\n");
});

test("starts with the rest of a line whose start left the scrollback", async () => {
  const { before, after, startRow } = await textAt("abcde".repeat(20), 4);
  expect([before, after, startRow]).toEqual(["", "abcde".repeat(13), 0]);
});

test("has only the screen of a full-screen program", async () => {
  expect(await textAt("shell\r\n\u001b[?1049h\u001b[Hvim", 0)).toEqual({ before: "", after: "vim\n\n", startRow: 0 });
});
