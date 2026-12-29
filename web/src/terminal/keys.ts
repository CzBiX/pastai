/** A helper key of the phone's key bar. */
export type HelperKey = "Escape" | "Tab" | "ArrowUp" | "ArrowDown" | "ArrowRight" | "ArrowLeft";

const ARROWS: Partial<Record<HelperKey, string>> = {
  ArrowUp: "A",
  ArrowDown: "B",
  ArrowRight: "C",
  ArrowLeft: "D",
};

/** What a terminal sends for a key; `application` is its cursor key mode. */
export function keySequence(key: HelperKey, ctrl: boolean, application: boolean): string {
  if (key === "Escape") return "\x1b";
  if (key === "Tab") return "\t";
  return ctrl ? `\x1b[1;5${ARROWS[key]}` : `\x1b${application ? "O" : "["}${ARROWS[key]}`;
}

/** What a typed character becomes with Ctrl; the text as it is when it has no such form. */
export function withCtrl(text: string): string {
  if (/^[a-z@[\\\]^_]$/i.test(text)) return String.fromCharCode(text.toUpperCase().charCodeAt(0) & 0x1f);
  if (text === " ") return "\0";
  if (text === "/" || text === "-") return "\x1f";
  if (text === "?") return "\x7f";
  return text;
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
