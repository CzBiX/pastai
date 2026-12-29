import { relativePath } from "../lib/path";
import type { PatchLine } from "./patch";

/** Selected lines of a file. */
export interface CodeSelection {
  from: number;
  to: number;
  /** The numbers are those from before the change, because nothing else was selected. */
  removed?: boolean;
  /** The code has the signs of a diff. */
  diff?: boolean;
  code: () => string;
}

/** The lines of a patch from one index to another, both included; undefined when there is no code in them. */
export function selectPatch(lines: readonly PatchLine[], from: number, to: number): CodeSelection | undefined {
  const chosen = lines.slice(from, to + 1).filter(line => line.kind !== "hunk" && line.kind !== "note");
  const present = chosen.filter(line => line.kind !== "removed");
  const removed = present.length === 0;
  const diff = !removed && present.length < chosen.length;
  const numbers = removed ? chosen.map(line => line.old) : present.map(line => line.new);
  if (numbers.length === 0) return undefined;
  const sign = { added: "+", removed: "-", context: " ", hunk: "", note: "" };
  return {
    from: numbers[0]!,
    to: numbers.at(-1)!,
    ...(removed && { removed }),
    ...(diff && { diff }),
    code: () => chosen.map(line => (diff ? sign[line.kind] : "") + line.text).join("\n"),
  };
}

/** Larger code is not put into a message: the agent can read the file. */
const MAX_CODE = 50_000;

/** What goes into a message for selected code: where it is, for an agent working in `cwd`, and the code itself. */
export function codeReference(cwd: string, path: string, selection: CodeSelection): string {
  const { from, to } = selection;
  const place = `${relativePath(cwd, path)}:${from}${to > from ? `-${to}` : ""}`;
  // A name with a backtick would end the quote.
  const quoted = place.includes("`") ? place : `\`${place}\``;
  const heading = `${quoted}${selection.removed ? " (removed lines)" : ""}\n`;
  const code = selection.code();
  if (code.length > MAX_CODE) return heading;
  const longest = Math.max(0, ...(code.match(/`+/g) ?? []).map(run => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const extension = /[^/.]\.([\w+-]+)$/.exec(path)?.[1] ?? "";
  return `${heading}${fence}${selection.diff ? "diff" : extension}\n${code}\n${fence}\n`;
}
