import { MAX_LINE, type PatchLine } from "./patch";

/** Ranges of a line's text that changed, as `[start, end)`. */
export type Marks = readonly (readonly [start: number, end: number])[];

interface Token {
  text: string;
  start: number;
  end: number;
  space: boolean;
}

const TOKEN = /[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu;
/** Above this, no common subsequence is searched in a line. */
const MAX_CELLS = 100_000;
/** Lines that share less with each other are not highlighted inside. */
const MIN_SIMILARITY = 0.4;
/** Blocks with more line pairs than this are not aligned. */
const MAX_PAIRS = 400;

interface Pairing {
  old: Marks;
  new: Marks;
  similarity: number;
}

function tokensOf(text: string): Token[] {
  const tokens: Token[] = [];
  for (const match of text.matchAll(TOKEN)) {
    const start = match.index!;
    tokens.push({ text: match[0], start, end: start + match[0].length, space: /\s/.test(match[0]) });
  }
  return tokens;
}

/** The tokens that differ between two lines, when they are alike enough to tell. */
function pairOf(before: Token[], after: Token[], oldText: string, newText: string): Pairing | undefined {
  const matchedOld = new Uint8Array(before.length);
  const matchedNew = new Uint8Array(after.length);
  let matched = 0;
  // The same tokens at the ends do not need the table.
  let [head, headNew] = [0, 0];
  while (head < before.length && headNew < after.length && before[head]!.text === after[headNew]!.text) {
    matchedOld[head] = matchedNew[headNew] = 1;
    matched += before[head]!.text.length;
    head++;
    headNew++;
  }
  let [tail, tailNew] = [before.length, after.length];
  while (tail > head && tailNew > headNew && before[tail - 1]!.text === after[tailNew - 1]!.text) {
    matchedOld[tail - 1] = matchedNew[tailNew - 1] = 1;
    matched += before[tail - 1]!.text.length;
    tail--;
    tailNew--;
  }
  const rows = tail - head;
  const columns = tailNew - headNew;
  if (rows > 0 && columns > 0) {
    if (rows * columns > MAX_CELLS) return undefined;
    // Weights are token lengths, so that long words count more than punctuation.
    const table = new Uint32Array((rows + 1) * (columns + 1));
    const width = columns + 1;
    for (let i = rows - 1; i >= 0; i--)
      for (let j = columns - 1; j >= 0; j--) {
        const old = before[head + i]!.text;
        table[i * width + j] =
          old === after[headNew + j]!.text
            ? old.length + table[(i + 1) * width + j + 1]!
            : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
      }
    let i = 0;
    let j = 0;
    while (i < rows && j < columns) {
      const old = before[head + i]!.text;
      if (old === after[headNew + j]!.text && table[i * width + j] === old.length + table[(i + 1) * width + j + 1]!) {
        matchedOld[head + i] = matchedNew[headNew + j] = 1;
        matched += old.length;
        i++;
        j++;
      } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) i++;
      else j++;
    }
  }
  const total = oldText.length + newText.length;
  const similarity = total > 0 ? (2 * matched) / total : 0;
  if (similarity < MIN_SIMILARITY) return undefined;
  return { old: rangesOf(before, matchedOld), new: rangesOf(after, matchedNew), similarity };
}

/** The parts of the line that were not matched; whitespace at either end is left out. */
function rangesOf(tokens: Token[], matched: Uint8Array): Marks {
  const marks: [number, number][] = [];
  let start = -1;
  let end = -1;
  for (let at = 0; at < tokens.length; at++) {
    if (matched[at]) {
      if (start >= 0) marks.push([start, end]);
      start = end = -1;
    } else if (!tokens[at]!.space) {
      if (start < 0) start = tokens[at]!.start;
      end = tokens[at]!.end;
    }
  }
  if (start >= 0) marks.push([start, end]);
  return marks;
}

function bolden(before: PatchLine, after: PatchLine, marks: Map<PatchLine, Marks>): void {
  if (before.text.length > MAX_LINE || after.text.length > MAX_LINE) return;
  const pair = pairOf(tokensOf(before.text), tokensOf(after.text), before.text, after.text);
  if (!pair) return;
  marks.set(before, pair.old);
  marks.set(after, pair.new);
}

/** Pairs changed lines of each block and marks the parts of them that differ. */
function pairBlock(removed: PatchLine[], added: PatchLine[], marks: Map<PatchLine, Marks>): void {
  if (removed.length === 0 || added.length === 0) return;
  const rows = removed.length;
  const columns = added.length;
  if (rows === columns) {
    for (let at = 0; at < rows; at++) bolden(removed[at]!, added[at]!, marks);
    return;
  }
  if (rows * columns > MAX_PAIRS) return;
  const pairs: (Pairing | undefined)[][] = [];
  for (let i = 0; i < rows; i++) {
    const row: (Pairing | undefined)[] = [];
    for (let j = 0; j < columns; j++) {
      const [before, after] = [removed[i]!, added[j]!];
      row.push(
        before.text.length > MAX_LINE || after.text.length > MAX_LINE
          ? undefined
          : pairOf(tokensOf(before.text), tokensOf(after.text), before.text, after.text),
      );
    }
    pairs.push(row);
  }
  // The best order-preserving pairing, leaving lines out on both sides.
  const width = columns + 1;
  const best = new Uint32Array((rows + 1) * width);
  // 0: skip a removed line, 1: skip an added line, 2: pair them.
  const choice = new Uint8Array(rows * columns);
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--) {
      const skipRemoved = best[(i + 1) * width + j]!;
      const skipAdded = best[i * width + j + 1]!;
      const pair = pairs[i]![j];
      const take = pair ? best[(i + 1) * width + j + 1]! + Math.round(pair.similarity * 1000) : -1;
      if (take >= skipRemoved && take >= skipAdded) {
        best[i * width + j] = take;
        choice[i * columns + j] = 2;
      } else if (skipRemoved >= skipAdded) {
        best[i * width + j] = skipRemoved;
        choice[i * columns + j] = 0;
      } else {
        best[i * width + j] = skipAdded;
        choice[i * columns + j] = 1;
      }
    }
  let i = 0;
  let j = 0;
  while (i < rows && j < columns) {
    const step = choice[i * columns + j];
    if (step === 2) {
      const pair = pairs[i]![j]!;
      marks.set(removed[i]!, pair.old);
      marks.set(added[j]!, pair.new);
      i++;
      j++;
    } else if (step === 0) i++;
    else j++;
  }
}

/** The parts of every changed line that differ from its counterpart. */
export function markChanged(lines: readonly PatchLine[]): Map<PatchLine, Marks> {
  const marks = new Map<PatchLine, Marks>();
  let removed: PatchLine[] = [];
  let added: PatchLine[] = [];
  const flush = () => {
    pairBlock(removed, added, marks);
    removed = [];
    added = [];
  };
  for (const line of lines) {
    if (line.kind === "removed") removed.push(line);
    else if (line.kind === "added") added.push(line);
    else flush();
  }
  flush();
  return marks;
}
