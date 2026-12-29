import { Terminal } from "@xterm/xterm";
import { expect, test } from "vitest";
import { WidthAddon } from "./width";

/** Cells that a text takes. */
async function cells(text: string): Promise<number> {
  const terminal = new Terminal({ allowProposedApi: true });
  terminal.loadAddon(new WidthAddon());
  await new Promise<void>(resolve => terminal.write(text, resolve));
  return terminal.buffer.active.cursorX;
}

test.each([
  ["abc", 3],
  ["中文", 4],
  ["e\u0301", 1],
  ["⚠", 1],
  ["⚠\ufe0f", 2],
  ["1\ufe0f\u20e3", 2],
  ["😀🚀", 4],
  ["🫠🩷", 4],
  ["👍🏽", 2],
  ["👨‍👩‍👧", 2],
  ["🇨🇳🇯🇵", 4],
  ["─│✓…⠙", 5],
])("%s takes %i cells", async (text, count) => {
  expect(await cells(text)).toBe(count);
});
