/** A helper key of the phone's key bar. */
export type HelperKey =
  | "Escape"
  | "Tab"
  | "ArrowUp"
  | "ArrowDown"
  | "ArrowRight"
  | "ArrowLeft"
  | "Home"
  | "End"
  | "PageUp"
  | "PageDown";

/** Whether Ctrl or Alt of the key bar is held for the next key. */
export interface Modifiers {
  ctrl: boolean;
  alt: boolean;
}

type ArrowKey = "ArrowUp" | "ArrowDown" | "ArrowRight" | "ArrowLeft";

const ARROWS: Record<ArrowKey, string> = {
  ArrowUp: "A",
  ArrowDown: "B",
  ArrowRight: "C",
  ArrowLeft: "D",
};

/** What a terminal sends for a key; `application` is its cursor key mode. */
export function keySequence(key: HelperKey, modifiers: Modifiers, application: boolean): string {
  if (key === "Escape") return modifiers.alt ? "\x1b\x1b" : "\x1b";
  if (key === "Tab") return modifiers.alt ? "\x1b\t" : "\t";
  const modifier = 1 + (modifiers.alt ? 2 : 0) + (modifiers.ctrl ? 4 : 0);
  if (key === "Home" || key === "End") {
    const final = key === "Home" ? "H" : "F";
    if (modifier > 1) return `\x1b[1;${modifier}${final}`;
    return `\x1b${application ? "O" : "["}${final}`;
  }
  if (key === "PageUp" || key === "PageDown") {
    const page = key === "PageUp" ? "5" : "6";
    return modifier > 1 ? `\x1b[${page};${modifier}~` : `\x1b[${page}~`;
  }
  const arrow = ARROWS[key];
  if (modifier > 1) return `\x1b[1;${modifier}${arrow}`;
  return `\x1b${application ? "O" : "["}${arrow}`;
}

/** What a typed character becomes with Ctrl; the text as it is when it has no such form. */
export function withCtrl(text: string): string {
  if (/^[a-z@[\\\]^_]$/i.test(text)) return String.fromCharCode(text.toUpperCase().charCodeAt(0) & 0x1f);
  if (text === " ") return "\0";
  if (text === "/" || text === "-") return "\x1f";
  if (text === "?") return "\x7f";
  return text;
}

/** What a typed character becomes while the modifiers are held. */
export function withModifiers(text: string, modifiers: Modifiers): string {
  const typed = modifiers.ctrl ? withCtrl(text) : text;
  return modifiers.alt ? `\x1b${typed}` : typed;
}

/**
 * What xterm.js wants to send: typed by the user, or said by the terminal itself. That is an answer to a query
 * (`answering`), or a focus report, which must not count as use of the terminal: losing the focus sends one too.
 * Undefined for what must not be sent, because the query is in replayed output and was answered then.
 */
export function inputKind(text: string, answering: boolean, replaying: boolean): "typed" | "said" | undefined {
  if (answering) return replaying ? undefined : "said";
  return text === "\x1b[I" || text === "\x1b[O" ? "said" : "typed";
}
