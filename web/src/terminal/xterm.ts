import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { type IBufferRange, type IFunctionIdentifier, type ITheme, Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { readClipboard } from "../lib/clipboard";
import type { TerminalSize } from "../state/terminals";
import { isMac } from "../state/ui";
import { type HelperKey, inputKind, keySequence, type Modifiers, withModifiers } from "./keys";
import { bufferText } from "./snapshot";
import { touchGestures } from "./touch-gestures";
import { WidthAddon } from "./width";

// Loaded with import() when a terminal is first shown: xterm.js is large.

/** Sequences that make xterm.js send something to the program by itself. */
const QUERIES: IFunctionIdentifier[] = [
  { final: "c" },
  { prefix: ">", final: "c" },
  { prefix: "=", final: "c" },
  { final: "n" },
  { prefix: "?", final: "n" },
  { intermediates: "$", final: "p" },
  { prefix: "?", intermediates: "$", final: "p" },
  { final: "t" },
  { prefix: ">", final: "q" },
  // Turning on focus reports sends the first one.
  { prefix: "?", final: "h" },
];
const COLOR_QUERIES = [4, 10, 11, 12];

const COLORS = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"] as const;

const FONT_SIZE = 13;

/** The text of a terminal at one moment, and what it takes to show it in the same place. */
export interface Snapshot {
  /** The text is split at a line whose place is known. */
  before: string;
  after: string;
  /** Where that line is on the page, in pixels; above the terminal when it starts further up. */
  top: number;
  lineHeight: number;
  fontSize: number;
  cols: number;
}

interface ScreenOptions {
  /** What the user typed or pasted. */
  onInput: (data: Uint8Array) => void;
  /** What the terminal itself tells the program: answers and focus reports. */
  onAnswer: (data: Uint8Array) => void;
  /** A link whose text is not its address was clicked. */
  onHiddenLink: (url: string) => void;
  /** Output is on screen, or was scrolled away. */
  onShown: (bytes: number) => void;
  /** Ctrl or Alt of the key bar is held; `releaseModifiers` lets go of both. */
  modifiers: () => Modifiers;
  releaseModifiers: () => void;
  /** A finger rested on the terminal, at this height of the page. */
  onHold: (y: number) => void;
}

/** A terminal on the page. */
export class Screen {
  readonly #terminal: Terminal;
  readonly #fit = new FitAddon();
  readonly #element: HTMLElement;
  readonly #options: ScreenOptions;
  readonly #stopTouch: () => void;
  readonly #encoder = new TextEncoder();
  /** Bytes still to come that were shown before, here or elsewhere. */
  #replayLeft = 0;
  /** Such bytes are being shown: what they ask was answered. */
  #replaying = false;
  /** The parser is at a query, so what is sent now is an answer. */
  #answering = false;

  /** `element` should have no other content; the terminal fits into it. */
  constructor(element: HTMLElement, options: ScreenOptions) {
    this.#element = element;
    this.#options = options;
    const terminal = new Terminal({
      allowProposedApi: true,
      cursorBlink: true,
      fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono"),
      fontSize: FONT_SIZE,
      lineHeight: 1.2,
      // Links whose text the program chose.
      linkHandler: {
        activate: (_, url, range) => {
          if (this.#textOf(range) === url) openLink(url);
          else if (isWebLink(url)) options.onHiddenLink(url);
        },
        hover: (_, url) => (element.title = url),
        leave: () => element.removeAttribute("title"),
      },
      minimumContrastRatio: 4.5,
      scrollback: 5000,
      theme: readTheme(element),
    });
    this.#terminal = terminal;
    terminal.loadAddon(this.#fit);
    terminal.loadAddon(new WidthAddon());
    terminal.loadAddon(new WebLinksAddon((_, url) => openLink(url)));
    terminal.attachCustomKeyEventHandler(event => this.#onKey(event));

    // These run before the handlers of xterm.js, which answer right away.
    const answers = () => {
      this.#answering = true;
      queueMicrotask(() => (this.#answering = false));
      return false;
    };
    for (const query of QUERIES) terminal.parser.registerCsiHandler(query, answers);
    for (const query of COLOR_QUERIES) terminal.parser.registerOscHandler(query, answers);
    terminal.parser.registerDcsHandler({ intermediates: "$", final: "q" }, answers);

    terminal.onData(text => this.#onData(text));
    // Mouse positions in an old encoding, a byte per character.
    terminal.onBinary(text => options.onInput(Uint8Array.from(text, char => char.charCodeAt(0))));
    terminal.open(element);
    terminal.textarea!.addEventListener("input", event => this.#onComposition(event as InputEvent));
    this.#stopTouch = touchGestures(
      element,
      () => this.#lineHeight,
      (lines, at) => this.#scroll(lines, at),
      at => options.onHold(at.clientY),
    );
  }

  get #screen(): Element {
    return this.#terminal.element!.querySelector(".xterm-screen")!;
  }

  get #lineHeight(): number {
    return this.#screen.clientHeight / this.#terminal.rows;
  }

  get size(): TerminalSize {
    return { cols: this.#terminal.cols, rows: this.#terminal.rows };
  }

  /** The size that fills the element; undefined while it is hidden. */
  fittingSize(): TerminalSize | undefined {
    const size = this.#element.clientHeight > 0 ? this.#fit.proposeDimensions() : undefined;
    return size && size.cols > 0 && size.rows > 0 ? { cols: size.cols, rows: size.rows } : undefined;
  }

  resize({ cols, rows }: TerminalSize): void {
    if (cols !== this.#terminal.cols || rows !== this.#terminal.rows) this.#terminal.resize(cols, rows);
  }

  /** The output starts over; what clears the terminal is part of it. The queries in the first bytes are not answered. */
  restart(replay: number): void {
    this.#replayLeft = replay;
    // In turn with the output that is still being shown.
    this.#terminal.write("", () => (this.#replaying = replay > 0));
  }

  write(data: Uint8Array): void {
    const seen = data.subarray(0, this.#replayLeft);
    if (seen.length > 0) {
      this.#replayLeft -= seen.length;
      const last = this.#replayLeft === 0;
      this.#terminal.write(seen, () => {
        if (last) this.#replaying = false;
        this.#options.onShown(seen.length);
      });
    }
    const fresh = data.subarray(seen.length);
    if (fresh.length > 0) this.#terminal.write(fresh, () => this.#options.onShown(fresh.length));
  }

  focus(): void {
    this.#terminal.focus();
  }

  /** Enables the on-screen keyboard when the terminal is tapped, or keeps it closed. */
  setKeyboard(enabled: boolean): void {
    const input = this.#terminal.textarea;
    if (!input) return;
    input.readOnly = !enabled;
    if (enabled) input.removeAttribute("inputmode");
    else {
      input.setAttribute("inputmode", "none");
      input.blur();
    }
  }

  /** Types a text, or a key by name. */
  press(key: { key: HelperKey } | { text: string }): void {
    if ("text" in key) this.#terminal.input(key.text);
    else {
      const modifiers = this.#options.modifiers();
      this.#options.releaseModifiers();
      this.#terminal.input(keySequence(key.key, modifiers, this.#terminal.modes.applicationCursorKeysMode));
    }
  }

  async paste(): Promise<void> {
    this.#terminal.paste(await readClipboard());
  }

  /** The text with its history. What is at height `y` of the page stays there, by default the first line. */
  snapshot(y?: number): Snapshot {
    const { cols, rows, buffer } = this.#terminal;
    const lineHeight = this.#lineHeight;
    const { top } = this.#screen.getBoundingClientRect();
    const { viewportY } = buffer.active;
    const row = y === undefined ? 0 : Math.max(0, Math.min(rows - 1, Math.floor((y - top) / lineHeight)));
    const { before, after, startRow } = bufferText(buffer.active, viewportY + row);
    return { before, after, top: top + (startRow - viewportY) * lineHeight, lineHeight, fontSize: FONT_SIZE, cols };
  }

  /** Takes the colors of the page again. */
  refreshTheme(): void {
    this.#terminal.options.theme = readTheme(this.#element);
  }

  dispose(): void {
    this.#stopTouch();
    this.#terminal.dispose();
  }

  #onData(text: string): void {
    const kind = inputKind(text, this.#answering, this.#replaying);
    if (kind === undefined) return;
    if (kind === "said") {
      const data = this.#encoder.encode(text);
      if (this.#answering) this.#options.onAnswer(data);
      // First this client takes the terminal over, if it got the focus.
      else setTimeout(() => this.#options.onAnswer(data));
      return;
    }
    let typed = text;
    const modifiers = this.#options.modifiers();
    if (modifiers.ctrl || modifiers.alt) {
      typed = withModifiers(text, modifiers);
      this.#options.releaseModifiers();
    }
    this.#options.onInput(this.#encoder.encode(typed));
  }

  #textOf({ start, end }: IBufferRange): string {
    let text = "";
    for (let y = start.y; y <= end.y; y++) {
      const line = this.#terminal.buffer.active.getLine(y - 1);
      text += line?.translateToString(false, y === start.y ? start.x - 1 : 0, y === end.y ? end.x : undefined) ?? "";
    }
    return text.trim();
  }

  /** Ctrl+C always goes to the program, so copying takes Shift where there is no Cmd. */
  #onKey(event: KeyboardEvent): boolean {
    if (isMac || !event.ctrlKey || !event.shiftKey || event.altKey) return true;
    if (event.code === "KeyC") {
      event.preventDefault();
      if (event.type === "keydown" && this.#terminal.hasSelection())
        void navigator.clipboard?.writeText(this.#terminal.getSelection());
      return false;
    }
    // The browser pastes.
    return event.code !== "KeyV";
  }

  /** On-screen keyboards hold a word back until it is complete, but with Ctrl a letter is all there is. */
  #onComposition(event: InputEvent): void {
    if (!event.isComposing || !event.data || !this.#options.modifiers().ctrl) return;
    const input = this.#terminal.textarea!;
    // Ends the composition. Its text stays in the input, from where it would be sent.
    input.blur();
    input.value = "";
    input.focus();
    this.#terminal.input(event.data.slice(-1));
  }

  #scroll(lines: number, at: Touch): void {
    const { buffer, modes } = this.#terminal;
    if (buffer.active.type === "normal" && modes.mouseTrackingMode === "none") {
      this.#terminal.scrollLines(lines);
      return;
    }
    // The program scrolls: xterm.js tells it by mouse reports or arrow keys, one for each event.
    const screen = this.#screen;
    const { clientX, clientY } = at;
    const deltaY = Math.sign(lines);
    const deltaMode = WheelEvent.DOM_DELTA_LINE;
    for (let left = Math.abs(lines); left > 0; left--)
      screen.dispatchEvent(
        new WheelEvent("wheel", { deltaY, deltaMode, clientX, clientY, bubbles: true, cancelable: true }),
      );
  }
}

const isWebLink = (url: string): boolean => /^https?:\/\//i.test(url);

function openLink(url: string): void {
  if (isWebLink(url)) window.open(url, "_blank", "noopener,noreferrer");
}

/** The colors of the page, resolved: xterm.js does not know variables or light-dark(). */
function readTheme(element: HTMLElement): ITheme {
  const probe = document.createElement("span");
  element.append(probe);
  const color = (name: string) => {
    probe.style.color = `var(--color-${name})`;
    return getComputedStyle(probe).color;
  };
  const theme: ITheme = {
    background: color("bg"),
    foreground: color("fg"),
    cursor: color("fg"),
    cursorAccent: color("bg"),
    selectionBackground: color("term-selection"),
    scrollbarSliderBackground: color("control-strong"),
    scrollbarSliderHoverBackground: color("control-strong"),
    scrollbarSliderActiveBackground: color("muted"),
  };
  for (const name of COLORS) {
    theme[name] = color(`term-${name}`);
    theme[`bright${name[0]!.toUpperCase()}${name.slice(1)}` as `bright${Capitalize<typeof name>}`] = color(
      `term-bright-${name}`,
    );
  }
  probe.remove();
  return theme;
}
