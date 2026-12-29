/** Text offered after the caret, by the rules of omp's composer. */

import { shellDraft } from "./shell";

/** The rest of the first predicted message that starts with the draft. */
export function predictionRest(predictions: string[], draft: string): string | undefined {
  const found = predictions.find(text => text.length > draft.length && text.startsWith(draft));
  return found?.slice(draft.length);
}

/** A completion omp gave: `suffix` completes the last word of `before`. */
export interface Word {
  before: string;
  suffix: string;
}

/** What is left of a completion while its word is typed. */
export function wordRest(word: Word | undefined, before: string): string | undefined {
  if (!word || !before.startsWith(word.before)) return undefined;
  const whole = word.before + word.suffix;
  return whole.length > before.length && whole.startsWith(before) ? whole.slice(before.length) : undefined;
}

/** The draft up to the caret when its last word may be completed; omp decides about the rest. */
export function wordQuery(draft: string, caret: number): string | undefined {
  if (caret < draft.length && draft[caret] !== "\n") return undefined;
  if (draft.length > 20_000 || draft.startsWith("/") || shellDraft(draft)) return undefined;
  const before = draft.slice(0, caret);
  return /[\p{L}\p{M}']$/u.test(before) ? before : undefined;
}

/** A draft and the end of the space that was added to it after a completed word. */
export interface Space {
  draft: string;
  end: number;
}

/**
 * Where to delete a character after typing right behind the added space: it stands
 * for a typed space and gives way to closing punctuation.
 */
export function settleSpace(space: Space, draft: string, caret: number): number | undefined {
  const { end } = space;
  if (caret !== end + 1 || draft.slice(0, end) + draft.slice(caret) !== space.draft) return undefined;
  const typed = draft[end]!;
  if (typed === " ") return end;
  return /[-.,;:!?)\]}\n。，；：！？、）】》]/.test(typed) ? end - 1 : undefined;
}
