import { createEffect, createMemo, createSignal } from "solid-js";
import { predictionRest, settleSpace, type Space, type Word, wordQuery, wordRest } from "../../lib/ghost";
import type { PredictWordResult } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { isTouch } from "../../state/ui";
import type { Completion } from "./completion";

/** Text shown behind the caret that a key or button inserts. */
export interface Ghost {
  text: () => string | undefined;
  /** The draft before it. */
  before: () => string;
  /** What `takePrediction` would do; undefined for nothing. */
  offer: () => string | undefined;
  /** Takes the predicted message or opens the list; false when there is none. */
  takePrediction: () => boolean;
  onKeyDown: (event: KeyboardEvent) => boolean;
  onInput: () => void;
  /** The caret may have moved. */
  onCaret: () => void;
  setComposing: (composing: boolean) => void;
}

/** Offers the predicted next message and completes words, as omp's composer does. */
export function createGhost(session: () => Session, completion: Completion, input: () => HTMLTextAreaElement): Ghost {
  /** -1 while text is selected. */
  const [caret, setCaret] = createSignal(0);
  const [composing, setComposing] = createSignal(false);
  const [word, setWord] = createSignal<Word | undefined>(() => void session());
  let space: Space | undefined;

  const ready = () => !composing() && !completion.open() && !session().sending();
  const predictions = createMemo(() => session().data.state.predictions ?? []);
  const atEnd = () => caret() === session().draft().length && !session().draft().includes("\n");
  /** Several predictions, one of which is the draft: the others can be listed. */
  const listable = createMemo(
    () => ready() && atEnd() && predictions().length > 1 && predictions().includes(session().draft()),
  );
  const prediction = createMemo(() =>
    ready() && atEnd() && !listable() ? predictionRest(predictions(), session().draft()) : undefined,
  );

  // Touch keyboards complete words themselves.
  const query = createMemo(() =>
    ready() && completion.focused() && !isTouch() && !listable() && prediction() === undefined
      ? wordQuery(session().draft(), caret())
      : undefined,
  );
  const completed = createMemo(() => {
    const before = query();
    return before === undefined ? undefined : wordRest(word(), before);
  });

  // One request at a time, the newest waits.
  let asking = false;
  let waiting: string | undefined;
  /** The session that could not answer; not asked again until something changed. */
  let refused: Session | undefined;
  const ask = (from: Session, before: string) => {
    if (from === refused) return;
    if (asking) {
      waiting = before;
      return;
    }
    asking = true;
    from
      .call<PredictWordResult>("predictWord", { text: before })
      .then(
        ({ suffix }) => {
          if (suffix && session() === from) setWord({ before, suffix });
        },
        () => {
          refused = from;
        },
      )
      .finally(() => {
        asking = false;
        const next = waiting;
        waiting = undefined;
        if (next !== undefined && session() === from) ask(from, next);
      });
  };
  createEffect(
    () => {
      const { running, modelMissing } = session().data.state;
      return [session().host.connection.status(), running, modelMissing];
    },
    () => {
      refused = undefined;
    },
  );
  createEffect(
    () => (session().host.connection.status() === "online" ? { from: session(), before: query() } : undefined),
    wanted => {
      if (wanted?.before !== undefined) ask(wanted.from, wanted.before);
    },
  );

  const insert = (text: string) => {
    const box = input();
    box.focus();
    // Unlike a change of the value, this can be undone.
    if (!document.execCommand("insertText", false, text)) {
      box.setRangeText(text, box.selectionStart, box.selectionEnd, "end");
      onInput();
    }
  };
  const takePrediction = () => {
    const rest = prediction();
    if (rest !== undefined) {
      const box = input();
      box.setSelectionRange(box.value.length, box.value.length);
      insert(rest);
      return true;
    }
    if (!listable()) return false;
    input().focus();
    completion.pick(predictions());
    return true;
  };
  const takeWord = (withSpace: boolean) => {
    const suffix = completed();
    const before = query();
    if (suffix === undefined || before === undefined) return false;
    session()
      .call("acceptWord", { text: before, suffix })
      .catch(() => {});
    insert(withSpace ? `${suffix} ` : suffix);
    if (withSpace) space = { draft: input().value, end: input().selectionStart };
    return true;
  };

  const onCaret = () => {
    const box = input();
    setCaret(box.selectionStart === box.selectionEnd ? box.selectionStart : -1);
  };
  const onInput = () => {
    const box = input();
    if (space) {
      const at = settleSpace(space, box.value, box.selectionStart);
      space = undefined;
      if (at !== undefined) box.setRangeText("", at, at + 1, "preserve");
    }
    session().setDraft(box.value);
    onCaret();
  };
  const onKeyDown = (event: KeyboardEvent): boolean => {
    if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return false;
    const tab = event.key === "Tab";
    if (!tab && event.key !== "ArrowRight") return false;
    if (!(prediction() !== undefined || tab ? takePrediction() || takeWord(tab) : takeWord(false))) return false;
    event.preventDefault();
    return true;
  };

  return {
    text: () =>
      prediction() ?? (listable() ? `  ${isTouch() ? "" : "Tab "}${predictions().length - 1} more` : completed()),
    before: () => session().draft().slice(0, Math.max(0, caret())),
    offer: () => {
      const rest = prediction();
      if (rest !== undefined) return `Use the suggested message: ${session().draft()}${rest}`;
      return listable() ? "Show the other suggested messages" : undefined;
    },
    takePrediction,
    onKeyDown,
    onInput,
    onCaret,
    setComposing,
  };
}
