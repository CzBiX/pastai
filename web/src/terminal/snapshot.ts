import type { IBuffer } from "@xterm/xterm";

/** The text of a buffer, split where the line that a row belongs to starts. Lines that the terminal wrapped are whole. */
export function bufferText(buffer: IBuffer, row: number): { before: string; after: string; startRow: number } {
  const lines: string[] = [];
  let split = 0;
  let startRow = 0;
  for (let y = 0; y < buffer.length; y++) {
    const line = buffer.getLine(y)!;
    // Cells never written to are left out: a wide character that did not fit leaves one before the wrap.
    const text = line.translateToString(true);
    if (line.isWrapped && lines.length > 0) lines[lines.length - 1] += text;
    else {
      if (y <= row) {
        split = lines.length;
        startRow = y;
      }
      lines.push(text);
    }
  }
  // Programs that draw the whole screen fill lines with spaces.
  const join = (part: string[]) => part.map(line => line.trimEnd()).join("\n");
  const before = join(lines.slice(0, split));
  return { before: split > 0 ? `${before}\n` : "", after: join(lines.slice(split)), startRow };
}
