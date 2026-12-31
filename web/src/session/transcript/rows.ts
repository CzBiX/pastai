import type { Block, Item, Live, Turn } from "../../protocol.gen";

/** A message of the agent. */
export interface Message {
  key: string;
  /** Absent for the message being streamed. */
  item?: Item;
  /** What it says led up to a reply that has followed in the same turn. */
  interim: boolean;
}

/** How the agent's turn went. */
export interface TurnEnd {
  turn: Turn;
  /** When its last reply or tool call ended. */
  endedAt: number;
  model?: string;
}

/** One row of the transcript. */
export interface Row {
  key: string;
  /** The item of the row, or of its last message; absent while that one is streamed. */
  item?: Item;
  /** The command of the user that this row shows, until the transcript has it. */
  shell?: string;
  /** Messages of the agent that show as one, because tool calls go on from one to the next. */
  messages: Message[];
  /** Starts the agent's turn. */
  first: boolean;
  /** Ends the agent's turn. */
  last: boolean;
  /** Belongs to the newest turn, so its tool calls may still run. */
  latest: boolean;
  /** The last message with text up to here in the turn, for a row that ends it. */
  answer?: Item;
  /** Set on a row that ends a turn. */
  end?: TurnEnd;
  /** Items where branches part: the row's own, and those without a row next to it. */
  forks: Item[];
  /** The files attached to a message of the user. */
  files: Item[];
}

/** Blocks with something to show; omp sends empty ones while it starts them. */
export const shownBlocks = (blocks: readonly Block[] | undefined): Block[] =>
  (blocks ?? []).filter(block => (block.type !== "text" && block.type !== "thinking") || /\S/.test(block.text ?? ""));

export const blockText = (item: { blocks?: Block[] }): string =>
  (item.blocks ?? [])
    .filter(block => block.type === "text")
    .map(block => block.text ?? "")
    .join("\n\n");

/** Whether a block is a step of the agent's work rather than something it says. */
export const isWork = (block: Block | undefined): boolean => block?.type === "tool" || block?.type === "thinking";

/** A block and where it comes from. */
export interface Piece {
  /** Names the block among all of the transcript; the tool call id for a tool call. */
  id: string;
  block: Block;
  message: Message;
  /** The last block of its message. */
  last: boolean;
}

/** Blocks in the order they show; tool calls in a row, with the thoughts among them, are one part. */
export function buildParts(messages: readonly Message[], blocksOf: (message: Message) => readonly Block[]): Piece[][] {
  const parts: Piece[][] = [];
  let run: Piece[] = [];
  const end = () => {
    if (run.some(piece => piece.block.type === "tool")) parts.push(run);
    else parts.push(...run.map(piece => [piece]));
    run = [];
  };
  for (const message of messages) {
    const blocks = blocksOf(message);
    for (const [index, block] of blocks.entries()) {
      const id = (block.type === "tool" && block.toolCallId) || `${message.key}:${index}`;
      const piece = { id, block, message, last: index === blocks.length - 1 };
      if (isWork(block)) run.push(piece);
      else {
        end();
        parts.push([piece]);
      }
    }
  }
  end();
  return parts;
}

/** The tool call at the end of the transcript, unless a message follows it; thoughts may. `live`: the streamed blocks. */
export function lastCall(rows: readonly Row[], live: readonly Block[] = []): string | undefined {
  const recorded = rows.at(-1)?.messages.flatMap(({ item }) => shownBlocks(item?.blocks)) ?? [];
  return [...recorded, ...live].findLast(block => !isWork(block) || block.toolCallId)?.toolCallId;
}

/** Kinds after which the agent starts a new turn. */
const BOUNDARY = new Set(["user", "continue", "clear", "shell"]);

const isEmpty = (item: Item) =>
  item.kind === "tool_result" ||
  (item.kind === "assistant" && !item.error && item.stopReason !== "aborted" && shownBlocks(item.blocks).length === 0);

/** Whether tool calls of the next message belong to those at the end of the row. */
const goesOn = ({ item, forks }: Row) =>
  !!item &&
  forks.length === 0 &&
  !item.error &&
  item.stopReason !== "aborted" &&
  item.stopReason !== "length" &&
  isWork(shownBlocks(item.blocks).at(-1));

const callsTool = (item: Item) => !!item.blocks?.some(block => block.type === "tool");

/** Whether the agent stopped with something to say, rather than to call a tool. It may still be woken in the same turn. */
const isReply = (item: Item) =>
  !item.error &&
  item.stopReason !== "aborted" &&
  !callsTool(item) &&
  shownBlocks(item.blocks).some(block => block.type === "text");

/**
 * Rows from the last /clear on, or all when that one is `revealed`. A streamed
 * message keeps its row when it is recorded: both have the same time. `known` are
 * the keys of the rows so far: a row that older messages join keeps its key.
 * Attached files belong to the message before them, unless that is not loaded.
 */
export function buildRows(
  items: readonly Item[],
  live: Live | undefined,
  revealed: string | undefined,
  known?: ReadonlySet<string>,
): Row[] {
  let start = items.length - 1;
  while (start > 0 && items[start]!.kind !== "clear") start--;
  if (items[start]?.id === revealed) start = 0;

  const rows: Row[] = [];
  const keys = new Set<string>();
  let turn: Row | undefined;
  /** The last message of the user, until the agent replies. */
  let asked: Row | undefined;
  let answer: Item | undefined;
  /** Messages of the turn that call tools, until a reply follows. */
  let steps: Message[] = [];
  let turnEnd: TurnEnd | undefined;
  let forks: Item[] = [];
  const add = (key: string, item: Item | undefined) => {
    const row: Row = { key, item, messages: [], first: false, last: false, latest: false, forks, files: [] };
    forks = [];
    rows.push(row);
    return row;
  };
  const assistant = (key: string, item: Item | undefined) => {
    const before = rows.at(-1);
    const blocks = shownBlocks((item ?? live)?.blocks);
    let row: Row;
    if (before && before === turn && forks.length === 0 && goesOn(before) && isWork(blocks[0])) {
      row = before;
      row.item = item;
      if (known?.has(key)) row.key = key;
    } else {
      row = add(key, item);
      row.first = !turn;
    }
    keys.add(key);
    const message: Message = { key, item, interim: false };
    row.messages.push(message);
    if (item && callsTool(item)) steps.push(message);
    else if (item && isReply(item)) {
      for (const step of steps) step.interim = true;
      steps = [];
    }
    if (item && item.blocks?.some(block => block.type === "text")) answer = item;
    turn = row;
    asked = undefined;
  };
  const end = () => {
    if (turn) {
      turn.last = true;
      turn.answer = answer;
      turn.end = turnEnd;
    }
    asked = turn = answer = turnEnd = undefined;
    steps = [];
  };
  for (let i = Math.max(start, 0); i < items.length; i++) {
    const item = items[i]!;
    if (BOUNDARY.has(item.kind)) end();
    if (item.branches) forks.push(item);
    if (item.kind === "assistant" && item.turn)
      turnEnd = { turn: item.turn, endedAt: item.turn.endedAt, model: item.model };
    else if (item.kind === "tool_result" && turnEnd) turnEnd.endedAt = Math.max(turnEnd.endedAt, item.time);
    if (isEmpty(item)) continue;
    if (item.kind === "assistant") {
      const key = `a${item.time}`;
      assistant(keys.has(key) ? item.id : key, item);
    } else if (item.kind === "files" && asked) {
      asked.files.push(item);
      if (known?.has(item.id)) asked.key = item.id;
    } else {
      const row = add(item.id, item);
      if (item.kind === "user") asked = row;
    }
  }
  if (live && !keys.has(`a${live.time}`)) assistant(`a${live.time}`, undefined);
  end();
  rows.at(-1)?.forks.push(...forks);
  for (let i = rows.length - 1; i >= 0 && !(rows[i]!.item && BOUNDARY.has(rows[i]!.item!.kind)); i--)
    rows[i]!.latest = true;
  return rows;
}

/** Rows for commands of the user that the transcript does not have yet. */
export const shellRows = (ids: readonly string[]): Row[] =>
  ids.map(id => ({
    key: `shell:${id}`,
    shell: id,
    messages: [],
    first: false,
    last: false,
    latest: false,
    forks: [],
    files: [],
  }));

export const sameRow = (a: Row, b: Row): boolean =>
  a === b ||
  (a.item === b.item &&
    a.shell === b.shell &&
    a.messages.length === b.messages.length &&
    a.messages.every((message, index) => {
      const other = b.messages[index]!;
      return message.key === other.key && message.item === other.item && message.interim === other.interim;
    }) &&
    a.first === b.first &&
    a.last === b.last &&
    a.latest === b.latest &&
    a.answer === b.answer &&
    a.end?.turn === b.end?.turn &&
    a.end?.endedAt === b.end?.endedAt &&
    a.forks.length === b.forks.length &&
    a.forks.every((item, index) => item === b.forks[index]) &&
    a.files.length === b.files.length &&
    a.files.every((item, index) => item === b.files[index]));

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
      let height = row.last ? 40 : 0;
      for (const [piece] of buildParts(row.messages, message => shownBlocks(message.item?.blocks)))
        height += piece!.block.type === "text" ? 23 * lines(piece!.block.text) + 8 : 32;
      return height;
    }
    case "shell":
      return 60 + 18 * Math.min(18, lines(blockText(item)));
    default:
      return 40;
  }
}
