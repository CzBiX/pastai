/** Removes terminal escape codes and what carriage returns overwrote. */
export function plainText(text: string): string {
  return (
    text
      // oxlint-disable-next-line no-control-regex -- escape codes are what it looks for
      .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[ -/]*[0-~]/g, "")
      .replace(/\r+\n/g, "\n")
      .replace(/[^\n]*\r/g, "")
  );
}

/** Arguments of a tool call that is still being written; cut-off parts are left out. */
export function parsePartial(text: string): Record<string, unknown> {
  let closers = "";
  let quoted = false;
  let escaped = false;
  for (const char of text) {
    if (escaped) escaped = false;
    else if (quoted) {
      if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{") closers = `}${closers}`;
    else if (char === "[") closers = `]${closers}`;
    else if (char === "}" || char === "]") closers = closers.slice(1);
  }
  let open = escaped ? text.slice(0, -1) : text;
  if (quoted) open = `${open.replace(/\\u[\da-f]{0,3}$/i, "")}"`;
  for (const cut of [/$/, /,?\s*"(?:[^"\\]|\\.)*"\s*:?\s*[\w.+-]*$/, /,\s*$/]) {
    try {
      const value: unknown = JSON.parse(open.replace(cut, "") + closers);
      return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    } catch {
      // Try with less.
    }
  }
  return {};
}

export interface DiffLine {
  sign: "+" | "-" | " ";
  /** 0 for a gap between hunks. */
  number: number;
  text: string;
}

/** Parses omp's diff: lines like "+12|text", blank ones between hunks. */
export function parseDiff(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const line of diff.split("\n")) {
    const match = /^([ +-])\s*(\d+)\|(.*)$/.exec(line);
    const last = lines.at(-1);
    const number = match ? Number(match[2]) : 0;
    // Files follow each other without a gap line.
    const restarts = match && match[1] === " " && last && number < last.number;
    if ((!match || restarts) && last && last.number > 0) lines.push({ sign: " ", number: 0, text: "" });
    if (match) lines.push({ sign: match[1] as DiffLine["sign"], number, text: match[3]! });
  }
  if (lines.at(-1)?.number === 0) lines.pop();
  return lines;
}

export function diffStat(diff: string): { added: number; removed: number } {
  return { added: diff.match(/^\+\s*\d+\|/gm)?.length ?? 0, removed: diff.match(/^-\s*\d+\|/gm)?.length ?? 0 };
}

const clock = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat(undefined, { month: "numeric", day: "numeric" });
const full = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "medium" });

/** Time of day, with the date when it was not today. */
export function shortTime(time: number): string {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString()
    ? clock.format(date)
    : `${day.format(date)} ${clock.format(date)}`;
}

export const fullTime = (time: number): string => full.format(time);

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** How long something took, to a tenth of a second below a minute. */
export const took = (ms: number): string =>
  ms < 1000 ? `${ms}ms` : ms < 59_950 ? `${(ms / 1000).toFixed(1)}s` : duration(ms);

const rate = new Intl.NumberFormat(undefined, { minimumFractionDigits: 1, maximumFractionDigits: 1 });

/** Generation speed, from tokens per second. */
export const speed = (tokensPerSecond: number): string => `${rate.format(tokensPerSecond)} tok/s`;

export const tokens = (count: number): string =>
  count < 1000 ? String(count) : `${(count / 1000).toFixed(count < 10_000 ? 1 : 0)}k`;
