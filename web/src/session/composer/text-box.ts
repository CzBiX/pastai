import { createSignal } from "solid-js";

/** The caret of the text box, and changes at it. */
export interface TextBox {
  element: () => HTMLTextAreaElement;
  /** -1 while text is selected. */
  caret: () => number;
  /** The caret may have moved. */
  onCaret: () => void;
  /** Replaces a range, as if the text had been typed. */
  replace: (from: number, to: number, text: string) => void;
  /** Moves the caret forward. */
  move: (by: number) => void;
}

export function createTextBox(element: () => HTMLTextAreaElement): TextBox {
  const [caret, setCaret] = createSignal(0);
  const onCaret = () => {
    const box = element();
    setCaret(box.selectionStart === box.selectionEnd ? box.selectionStart : -1);
  };
  return {
    element,
    caret,
    onCaret,
    move: by => {
      const box = element();
      box.setSelectionRange(box.selectionEnd + by, box.selectionEnd + by);
      onCaret();
    },
    replace: (from, to, text) => {
      const box = element();
      box.focus();
      box.setSelectionRange(from, to);
      // Unlike a change of the value, this can be undone.
      if (document.execCommand("insertText", false, text)) return;
      box.setRangeText(text, from, to, "end");
      box.dispatchEvent(new InputEvent("input", { bubbles: true }));
    },
  };
}
