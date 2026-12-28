import type { Block, Item, Live } from "../../protocol.gen";

/** One row of the transcript. */
export interface Row {
  key: string;
  /** Absent for the message being streamed. */
  item?: Item;
  /** Starts the agent's turn. */
  first: boolean;
  /** Ends the agent's turn. */
  last: boolean;
  /** Belongs to the newest turn, so its tool calls may still run. */
  latest: boolean;
  /** The last message with text up to here in the turn, for a row that ends it. */
  answer?: Item;
  /** Items where branches part: the row's own, and those without a row next to it. */
  forks: Item[];
}

/** Blocks with something to show; omp sends empty ones while it starts them. */
export const shownBlocks = (blocks: readonly Block[] | undefined): Block[] =>
  (blocks ?? []).filter(block => (block.type !== "text" && block.type !== "thinking") || /\S/.test(block.text ?? ""));

export const blockText = (item: { blocks?: Block[] }): string =>
  (item.blocks ?? [])
    .filter(block => block.type === "text")
    .map(block => block.text ?? "")
    .join("\n\n");

/** Kinds after which the agent starts a new turn. */
const BOUNDARY = new Set(["user", "continue", "clear", "shell"]);

const isEmpty = (item: Item) =>
  item.kind === "tool_result" ||
  (item.kind === "assistant" && !item.error && item.stopReason !== "aborted" && shownBlocks(item.blocks).length === 0);

/**
 * Rows from the last /clear on, or all when that one is `revealed`. A streamed
 * message keeps its row when it is recorded: both have the same time.
 */
export function buildRows(items: readonly Item[], live: Live | undefined, revealed: string | undefined): Row[] {
  let start = items.length - 1;
  while (start > 0 && items[start]!.kind !== "clear") start--;
  if (items[start]?.id === revealed) start = 0;

  const rows: Row[] = [];
  const keys = new Set<string>();
  let turn: Row | undefined;
  let answer: Item | undefined;
  let forks: Item[] = [];
  const add = (key: string, item: Item | undefined) => {
    const row: Row = { key, item, first: false, last: false, latest: false, forks };
    forks = [];
    keys.add(key);
    rows.push(row);
    return row;
  };
  const assistant = (key: string, item: Item | undefined) => {
    const row = add(key, item);
    row.first = !turn;
    if (item && item.blocks?.some(block => block.type === "text")) answer = item;
    turn = row;
  };
  const end = () => {
    if (turn) {
      turn.last = true;
      turn.answer = answer;
    }
    turn = answer = undefined;
  };
  for (let i = Math.max(start, 0); i < items.length; i++) {
    const item = items[i]!;
    if (BOUNDARY.has(item.kind)) end();
    if (item.branches) forks.push(item);
    if (isEmpty(item)) continue;
    if (item.kind === "assistant") {
      const key = `a${item.time}`;
      assistant(keys.has(key) ? item.id : key, item);
    } else add(item.id, item);
  }
  if (live && !keys.has(`a${live.time}`)) assistant(`a${live.time}`, undefined);
  end();
  rows.at(-1)?.forks.push(...forks);
  for (let i = rows.length - 1; i >= 0 && !(rows[i]!.item && BOUNDARY.has(rows[i]!.item!.kind)); i--)
    rows[i]!.latest = true;
  return rows;
}

export const sameRow = (a: Row, b: Row): boolean =>
  a === b ||
  (a.item === b.item &&
    a.first === b.first &&
    a.last === b.last &&
    a.latest === b.latest &&
    a.answer === b.answer &&
    a.forks.length === b.forks.length &&
    a.forks.every((item, index) => item === b.forks[index]));

/** Height to assume before a row was measured. */
export function estimateRow(row: Row | undefined, width: number): number {
  const item = row?.item;
  if (!item) return 40;
  const perLine = Math.max(20, Math.min(width, 796) / 9);
  const lines = (text = "") => Math.ceil(text.length / perLine) + (text.match(/\n/g)?.length ?? 0) * 0.6;
  switch (item.kind) {
    case "user":
      return 76 + 21 * Math.min(12, lines(blockText(item)));
    case "assistant": {
      let height = row.last ? 40 : 8;
      for (const block of item.blocks ?? []) height += block.type === "text" ? 23 * lines(block.text) + 8 : 32;
      return height;
    }
    case "shell":
      return 60 + 18 * Math.min(18, lines(blockText(item)));
    default:
      return 40;
  }
}
