const OPEN = "<inject>";
const CLOSE = "</inject>";

/** An answer around the message it drafts for the conversation. */
export interface InjectParts {
  before: string;
  /** Empty for `<inject/>`, which stands for the question itself. */
  inject: string;
  after: string;
  /** False while the block may still be streaming; it then runs to the end. */
  closed: boolean;
}

/**
 * Splits an answer at its last closed `<inject>` block, or else at its last opener,
 * as omp does (btw-inject.ts): a tag mentioned in the text around does not count.
 */
export function splitInject(answer: string): InjectParts | undefined {
  const close = answer.lastIndexOf(CLOSE);
  const open = close < OPEN.length ? -1 : answer.lastIndexOf(OPEN, close - OPEN.length);
  const empty = [...answer.matchAll(/<inject\s*\/>/g)].at(-1);
  if (empty && empty.index > open)
    return {
      before: answer.slice(0, empty.index),
      inject: "",
      after: answer.slice(empty.index + empty[0].length),
      closed: true,
    };
  const start = open < 0 ? answer.lastIndexOf(OPEN) : open;
  if (start < 0) return undefined;
  const end = open < 0 ? answer.length : answer.indexOf(CLOSE, start);
  return {
    before: answer.slice(0, start),
    inject: answer.slice(start + OPEN.length, end).trim(),
    after: answer.slice(end + CLOSE.length),
    closed: open >= 0,
  };
}
