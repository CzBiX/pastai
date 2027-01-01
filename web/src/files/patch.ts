/** Longer lines are cut on screen and left out of tokenization. */
export const MAX_LINE = 2000;

/** A line of a patch as it is shown. */
export interface PatchLine {
  /** `hunk` starts a part of the file; `note` says something about it. */
  kind: "context" | "added" | "removed" | "hunk" | "note";
  text: string;
  /** Line numbers before and after the change; 0 where there is none. */
  old: number;
  new: number;
}

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

/** Reads a unified diff of one file, as git writes it. */
export function parsePatch(patch: string): PatchLine[] {
  const lines: PatchLine[] = [];
  const note = (text: string) => lines.push({ kind: "note", text, old: 0, new: 0 });
  // What the hunk still has to give. Without counting, a removed line "-- a" would look like a header.
  let [oldLeft, newLeft] = [0, 0];
  let [oldLine, newLine] = [0, 0];
  let oldMode = "";
  for (const line of patch.split("\n")) {
    const text = line.slice(1).replace(/\r$/, "");
    if (line.startsWith("\\")) note("No newline at end of file");
    else if (oldLeft > 0 || newLeft > 0) {
      if (line.startsWith("+")) {
        lines.push({ kind: "added", text, old: 0, new: newLine++ });
        newLeft--;
      } else if (line.startsWith("-")) {
        lines.push({ kind: "removed", text, old: oldLine++, new: 0 });
        oldLeft--;
      } else {
        lines.push({ kind: "context", text, old: oldLine++, new: newLine++ });
        oldLeft--;
        newLeft--;
      }
    } else {
      const hunk = HUNK.exec(line);
      if (hunk) {
        [oldLine, newLine] = [Number(hunk[1]), Number(hunk[3])];
        [oldLeft, newLeft] = [Number(hunk[2] ?? 1), Number(hunk[4] ?? 1)];
        lines.push({ kind: "hunk", text: hunk[5]!, old: oldLine, new: newLine });
      } else if (line.startsWith("old mode ")) oldMode = line.slice(9);
      else if (line.startsWith("new mode ")) note(`Mode changed from ${oldMode} to ${line.slice(9)}`);
    }
  }
  return lines;
}
