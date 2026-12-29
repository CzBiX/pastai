import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
  bracketMatching,
  indentOnInput,
  indentUnit,
  type Language,
  LanguageDescription,
  syntaxHighlighting,
} from "@codemirror/language";
import { languages } from "@codemirror/language-data";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorSelection, EditorState, type Extension, StateEffect } from "@codemirror/state";
import {
  drawSelection,
  EditorView,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import { classHighlighter, highlightCode } from "@lezer/highlight";
import { isTouch } from "../state/ui";
import type { CodeSelection } from "./reference";

// Loaded only when a file is opened: CodeMirror is larger than the rest of the page.

/** An editor that is not on screen: its text, selection and history, and where it was scrolled to. */
interface Parked {
  state: EditorState;
  scroll: StateEffect<unknown>;
}

export interface EditorOptions {
  parent: HTMLElement;
  /** File name, which decides about the language. */
  name: string;
  text: string;
  /** What `park` returned for the same file. */
  parked: unknown;
  editable: boolean;
  wrap: boolean;
  onChange: (length: number, text: () => string) => void;
  onSelect: (selection: CodeSelection | undefined) => void;
}

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--color-fg)", backgroundColor: "var(--color-bg)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "1.6", overscrollBehavior: "contain" },
  ".cm-content": { caretColor: "var(--color-fg)", paddingBottom: "40dvh" },
  ".cm-cursor": { borderLeftColor: "var(--color-fg)" },
  ".cm-gutters": { backgroundColor: "var(--color-bg)", color: "var(--color-muted)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { paddingLeft: "12px", paddingRight: "12px", cursor: "pointer" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--color-fg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": {
    backgroundColor: "var(--color-selection)",
  },
  ".cm-selectionMatch": { backgroundColor: "var(--color-control-strong)" },
  ".cm-searchMatch": { backgroundColor: "var(--color-match)" },
  ".cm-searchMatch-selected": { outline: "2px solid var(--color-accent-text)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--color-control-strong)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "var(--color-removed)" },
  ".cm-panels": { backgroundColor: "var(--color-raised)", color: "var(--color-fg)" },
  ".cm-panels-top": { borderBottom: "1px solid var(--color-line)" },
});

/** The step of indentation that a text uses. */
function indentOf(text: string): string {
  const indents = text.slice(0, 50_000).match(/^(?:\t| {2,8}(?=\S))/gm) ?? [];
  if (indents.filter(indent => indent === "\t").length * 2 > indents.length) return "\t";
  const spaces = indents.filter(indent => indent !== "\t").map(indent => indent.length);
  return " ".repeat(spaces.length > 0 ? Math.min(...spaces) : 2);
}

async function languageOf(name: string): Promise<Extension & { language?: Language }> {
  try {
    return (await LanguageDescription.matchFilename(languages, name)?.load()) ?? [];
  } catch {
    // Without colors the text is still readable.
    return [];
  }
}

/** The selected lines, whole. */
function selectionOf(state: EditorState): CodeSelection | undefined {
  const range = state.selection.main;
  if (range.empty) return undefined;
  const first = state.doc.lineAt(range.from);
  let last = state.doc.lineAt(range.to);
  // Up to the start of a line does not include that line.
  if (last.from === range.to && last.number > first.number) last = state.doc.line(last.number - 1);
  return { from: first.number, to: last.number, code: () => state.sliceDoc(first.from, last.to) };
}

export function createEditor(options: EditorOptions) {
  const language = new Compartment();
  const editing = new Compartment();
  const wrapping = new Compartment();
  const editingOf = (editable: boolean): Extension => [
    EditorState.readOnly.of(!editable),
    EditorView.editable.of(editable),
    // Without it, a text that is only shown could not have the focus, and no key would work.
    EditorView.contentAttributes.of(editable ? {} : { tabindex: "0" }),
    editable ? highlightActiveLineGutter() : [],
  ];
  let editable = options.editable;
  /** A click on a number selects the line; Shift, or a second tap, extends the selection to it. */
  const selectLine = (view: EditorView, at: number, extend: boolean): boolean => {
    const { from, to } = view.state.doc.lineAt(at);
    const { main } = view.state.selection;
    const range =
      extend && !main.empty
        ? EditorSelection.range(Math.min(main.from, from), Math.max(main.to, to))
        : EditorSelection.range(from, to);
    view.dispatch({ selection: range });
    // On touch the focus would open the keyboard.
    if (!isTouch() || !editable) view.focus();
    return true;
  };
  const extensions: Extension = [
    // Other line ends stay in the text instead of being changed when it is saved.
    EditorState.lineSeparator.of("\n"),
    EditorView.clipboardInputFilter.of(text => text.replace(/\r\n?/g, "\n")),
    EditorState.tabSize.of(4),
    indentUnit.of(indentOf(options.text)),
    lineNumbers({
      domEventHandlers: {
        mousedown: (view, line, event) =>
          (event as MouseEvent).button === 0 &&
          selectLine(view, line.from, (event as MouseEvent).shiftKey || isTouch()),
      },
    }),
    highlightSpecialChars(),
    history(),
    drawSelection(),
    indentOnInput(),
    bracketMatching(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([...defaultKeymap, ...searchKeymap, ...historyKeymap, indentWithTab]),
    syntaxHighlighting(classHighlighter),
    theme,
    language.of([]),
    editing.of(editingOf(editable)),
    wrapping.of(options.wrap ? EditorView.lineWrapping : []),
    EditorView.contentAttributes.of({ "aria-label": options.name }),
    EditorView.updateListener.of(({ docChanged, selectionSet, state }) => {
      if (docChanged) {
        const { doc } = state;
        options.onChange(doc.length, () => doc.toString());
      }
      if (docChanged || selectionSet) options.onSelect(selectionOf(state));
    }),
  ];
  const parked = options.parked as Parked | undefined;
  const view = new EditorView({
    parent: options.parent,
    state: parked
      ? parked.state.update({ effects: StateEffect.reconfigure.of(extensions) }).state
      : EditorState.create({ doc: options.text, extensions }),
    scrollTo: parked?.scroll as ReturnType<EditorView["scrollSnapshot"]> | undefined,
  });
  options.onSelect(selectionOf(view.state));
  let destroyed = false;
  void languageOf(options.name).then(support => {
    if (!destroyed) view.dispatch({ effects: language.reconfigure(support) });
  });

  return {
    /** Shows another text with as little change as possible, so that the view stays where it is. */
    setText(text: string): void {
      const old = view.state.doc.toString();
      if (old === text) return;
      let from = 0;
      const shorter = Math.min(old.length, text.length);
      while (from < shorter && old.charCodeAt(from) === text.charCodeAt(from)) from++;
      let same = 0;
      while (same < shorter - from && old.charCodeAt(old.length - 1 - same) === text.charCodeAt(text.length - 1 - same))
        same++;
      const changes = view.state.changes({ from, to: old.length - same, insert: text.slice(from, text.length - same) });
      // Lines that come or go above the view would otherwise move it.
      view.dispatch({ changes, effects: view.scrollSnapshot().map(changes) ?? [] });
    },
    setEditable(value: boolean): void {
      editable = value;
      view.dispatch({ effects: editing.reconfigure(editingOf(value)) });
      if (value) view.focus();
    },
    setWrap(wrap: boolean): void {
      view.dispatch({ effects: wrapping.reconfigure(wrap ? EditorView.lineWrapping : []) });
    },
    goTo(number: number): void {
      const line = view.state.doc.line(Math.min(Math.max(1, number), view.state.doc.lines));
      view.dispatch({
        selection: { anchor: line.from },
        effects: EditorView.scrollIntoView(line.from, { y: "center" }),
      });
    },
    openSearch: (): void => void openSearchPanel(view),
    focus: (): void => view.focus(),
    /** Takes the editor off the page and returns what it needs to go on later. */
    park(): unknown {
      const left: Parked = { state: view.state, scroll: view.scrollSnapshot() };
      destroyed = true;
      view.destroy();
      return left;
    },
  };
}

export type CodeEditor = ReturnType<typeof createEditor>;

/** A piece of a line; the classes are those of code.css. */
export interface Span {
  text: string;
  class: string;
}

/** Splits texts into lines of colored pieces; undefined when the language is not known. */
export async function highlight(texts: string[], name: string): Promise<Span[][][] | undefined> {
  const parser = (await languageOf(name)).language?.parser;
  if (!parser) return undefined;
  return texts.map(text => {
    const lines: Span[][] = [[]];
    highlightCode(
      text,
      parser.parse(text),
      classHighlighter,
      (piece, classes) => lines.at(-1)!.push({ text: piece, class: classes }),
      () => lines.push([]),
    );
    return lines;
  });
}
