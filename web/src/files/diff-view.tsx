import { defaultRangeExtractor } from "@tanstack/virtual-core";
import { createEffect, createMemo, createSignal, For, onSettled, Show, untrack } from "solid-js";
import { RequestError } from "../lib/connection";
import { createVirtualizer } from "../lib/virtual";
import type { GitDiff, GitPart } from "../protocol.gen";
import type { Host } from "../state/host";
import { Spinner } from "../ui/spinner";
import "./code.css";
import type { Span } from "./editor";
import { type Marks, markChanged } from "./intraline";
import { panel } from "./panel-state";
import { MAX_LINE, type PatchLine, parsePatch } from "./patch";
import { type CodeSelection, selectPatch } from "./reference";
import { createRefresh } from "./refresh";

const LINE = 20;
/** Larger patches stay without colors: reading them would block the page. */
const MAX_COLORED = 300_000;
/** Selected rows kept in the page while they are scrolled out of it, so that the browser can copy them. */
const MAX_KEPT = 1000;

interface Loaded {
  diff: GitDiff;
  part: GitPart | undefined;
  lines: PatchLine[];
}

/** What changed in a file, with the numbers of both sides. */
export function DiffView(props: {
  host: Host;
  cwd: string;
  /** Absolute. */
  path: string;
  /** Leaves out the other uncommitted changes. */
  part: GitPart | undefined;
  /** Something is typed that git does not see. */
  unsaved: boolean;
  onSelect: (selection: CodeSelection | undefined) => void;
}) {
  const [loaded, setLoaded] = createSignal<Loaded>();
  const [error, setError] = createSignal("");
  createRefresh(
    () => ({ host: props.host, cwd: props.cwd, path: props.path, base: panel.base, part: props.part }),
    async ({ host, cwd, path, base, part }, isCurrent) => {
      try {
        const diff = await host.request<GitDiff>("git.diff", { cwd, path, base, part });
        if (!isCurrent()) return;
        setError("");
        const before = untrack(loaded);
        // The same patch again must not draw it again.
        if (before?.part !== part || JSON.stringify(before?.diff) !== JSON.stringify(diff))
          setLoaded({ diff, part, lines: parsePatch(diff.patch ?? "") });
      } catch (failure) {
        if (isCurrent() && failure instanceof RequestError && failure.code !== "disconnected")
          setError(failure.message);
      }
    },
  );
  const against = () => {
    const { diff, part } = loaded()!;
    if (diff.defaultBranch) return `changes since ${diff.defaultBranch}`;
    return part ? `${part} changes` : "uncommitted changes";
  };
  /** Why there is no patch to show. */
  const instead = () => {
    const { diff, lines } = loaded()!;
    if (!diff.repository) return "This file is not in a git repository.";
    if (diff.nested) return "This is another git repository.";
    if (diff.binary) return "The binary file changed.";
    if (lines.length > 0 || diff.oldPath) return undefined;
    if (diff.patch) return "The file is empty.";
    return `No ${against()}`;
  };
  return (
    <Show
      when={loaded() && !error()}
      fallback={
        <div class="flex flex-1 items-center justify-center p-6 text-muted">
          <Show when={error()} fallback={<Spinner />}>
            {text => <p class="text-danger">{text()}</p>}
          </Show>
        </div>
      }
    >
      <Show when={instead() === undefined} fallback={<p class="p-6 text-center text-muted">{instead()}</p>}>
        <p class="flex shrink-0 flex-wrap gap-x-3 border-b border-line px-3 py-1 text-xs text-muted">
          <span class="inline-block first-letter:uppercase">{against()}</span>
          <Show when={loaded()!.diff.oldPath}>
            {path => <span class="min-w-0 break-words">Renamed from {path()}</span>}
          </Show>
          <Show when={props.unsaved}>
            <span class="text-warning">Unsaved edits are not included</span>
          </Show>
          <Show when={loaded()!.diff.truncated}>
            <span class="text-warning">Too large to show in full</span>
          </Show>
        </p>
        <Lines
          lines={loaded()!.lines}
          name={props.path.slice(props.path.lastIndexOf("/") + 1)}
          onSelect={selection => props.onSelect(selection)}
        />
      </Show>
    </Show>
  );
}

/** Selected rows. */
interface Range {
  /** Where it began; the other end moves. */
  anchor: number;
  head: number;
  /** It is a selection of text by the browser. */
  native: boolean;
}

/** Adds the rows that the browser has selected to those in view. */
const keepSelected =
  (range: Range | undefined, count: number) => (view: Parameters<typeof defaultRangeExtractor>[0]) => {
    const indexes = defaultRangeExtractor(view);
    if (!range?.native) return indexes;
    const from = Math.min(range.anchor, range.head);
    const to = Math.min(Math.max(range.anchor, range.head), count - 1);
    if (to - from > MAX_KEPT) return indexes;
    for (let index = from; index <= to; index++) indexes.push(index);
    return [...new Set(indexes)].toSorted((a, b) => a - b);
  };

/** Shown width of a text in characters; those of East Asian scripts take two. */
export function widthOf(text: string): number {
  const cut = text.slice(0, MAX_LINE);
  const wide = cut.match(
    /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\u{1f300}-\u{1faff}]/gu,
  );
  const tabs = cut.match(/\t/g);
  return cut.length + (wide?.length ?? 0) + 3 * (tabs?.length ?? 0);
}

function Lines(props: { lines: PatchLine[]; name: string; onSelect: (selection: CodeSelection | undefined) => void }) {
  let scroller!: HTMLDivElement;
  const [range, setRange] = createSignal<Range>();
  /** Plain copy: an event can follow before the next flush. */
  let latest: Range | undefined;
  const select = (next: Range | undefined) => {
    latest = next;
    setRange(next);
  };
  const first = () => Math.min(range()?.anchor ?? Infinity, range()?.head ?? Infinity);
  const last = () => Math.max(range()?.anchor ?? -1, range()?.head ?? -1);

  const digits = createMemo(
    () => String(props.lines.reduce((max, line) => Math.max(max, line.old, line.new), 0)).length,
  );
  const width = createMemo(() => props.lines.reduce((max, line) => Math.max(max, widthOf(line.text)), 0));
  const { virtualizer, items, size } = createVirtualizer(() => {
    const { lines } = props;
    const { wrap } = panel;
    return {
      count: lines.length,
      getScrollElement: () => scroller,
      estimateSize: index => {
        if (!wrap) return LINE;
        const columns = Math.max(20, (scroller.clientWidth - 90) / 7.3);
        return LINE * Math.max(1, Math.ceil(widthOf(lines[index]!.text) / columns));
      },
      overscan: 20,
      paddingEnd: 80,
      rangeExtractor: keepSelected(range(), lines.length),
    };
  });
  createEffect(
    () => panel.wrap,
    () => virtualizer.measure(),
  );

  const [spans, setSpans] = createSignal<ReadonlyMap<PatchLine, Span[]>>(new Map());
  const [marks, setMarks] = createSignal<ReadonlyMap<PatchLine, Marks>>(new Map());
  createEffect(
    () => ({ lines: props.lines, name: props.name }),
    ({ lines, name }) => {
      select(undefined);
      setSpans(new Map());
      setMarks(new Map());
      if (lines.reduce((sum, line) => sum + line.text.length, 0) > MAX_COLORED) return;
      setMarks(markChanged(lines));
      let current = true;
      void import("./editor").then(
        async ({ highlight }) => {
          const parts = sides(lines);
          const colored = await highlight(
            parts.map(part => part.map(line => line.text).join("\n")),
            name,
          );
          if (!current || !colored) return;
          setSpans(
            new Map(parts.flatMap((part, index) => part.map((line, at) => [line, colored[index]![at] ?? []] as const))),
          );
        },
        // Colors are not worth a message.
        () => {},
      );
      return () => (current = false);
    },
  );

  createEffect(
    () => (range() ? selectPatch(props.lines, first(), last()) : undefined),
    selection => {
      props.onSelect(selection);
    },
  );
  onSettled(() => () => props.onSelect(undefined));

  /** The row that a node is in. */
  const rowOf = (node: Node | null): number | undefined => {
    const element = node instanceof Element ? node : node?.parentElement;
    const row = element?.closest<HTMLElement>("[data-line]");
    return row && scroller.contains(row) ? Number(row.dataset.line) : undefined;
  };
  onSettled(() => {
    const onSelection = () => {
      const selection = document.getSelection();
      if (!selection || selection.isCollapsed || !scroller.contains(selection.anchorNode)) {
        if (latest?.native) select(undefined);
        return;
      }
      const chosen = selection.getRangeAt(0);
      const from = rowOf(chosen.startContainer);
      let to = rowOf(chosen.endContainer);
      // Up to the start of a row does not include it.
      if (to !== undefined && from !== undefined && to > from && chosen.toString().endsWith("\n")) to--;
      if (from === undefined && to === undefined) return;
      const known = latest?.native ? latest : undefined;
      const next = {
        anchor: from ?? known?.anchor ?? to!,
        head: to ?? known?.head ?? from!,
        native: true,
      };
      if (next.anchor !== latest?.anchor || next.head !== latest.head || !latest.native) select(next);
    };
    document.addEventListener("selectionchange", onSelection);
    return () => document.removeEventListener("selectionchange", onSelection);
  });

  const extend = (index: number) => {
    document.getSelection()?.removeAllRanges();
    select({ anchor: latest?.anchor ?? index, head: index, native: false });
  };
  const start = (index: number) => {
    document.getSelection()?.removeAllRanges();
    select({ anchor: index, head: index, native: false });
  };
  const onNumberDown = (event: PointerEvent & { currentTarget: HTMLElement }, index: number) => {
    if (event.button !== 0 || event.pointerType === "touch") return;
    event.preventDefault();
    scroller.focus({ preventScroll: true });
    if (event.shiftKey) extend(index);
    else start(index);
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const onNumberMove = (event: PointerEvent & { currentTarget: HTMLElement }) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const { top, bottom } = scroller.getBoundingClientRect();
    if (event.clientY > bottom - LINE) scroller.scrollTop += LINE;
    else if (event.clientY < top + LINE) scroller.scrollTop -= LINE;
    const at = virtualizer.getVirtualItemForOffset(event.clientY - top + scroller.scrollTop);
    if (at && at.index !== latest?.head) extend(at.index);
  };
  /** A finger scrolls, so it taps the first and the last line. */
  const onNumberTap = (event: MouseEvent, index: number) => {
    if ((event as PointerEvent).pointerType !== "touch") return;
    if (latest && !latest.native && latest.anchor === latest.head && latest.anchor !== index) extend(index);
    else if (latest?.anchor === index && latest.head === index) select(undefined);
    else start(index);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && latest) {
      document.getSelection()?.removeAllRanges();
      select(undefined);
    } else if (event.shiftKey && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      const step = event.key === "ArrowDown" ? 1 : -1;
      const top = virtualizer.getVirtualItemForOffset(scroller.scrollTop)?.index ?? 0;
      const next = latest ? Math.min(props.lines.length - 1, Math.max(0, latest.head + step)) : top;
      extend(next);
      virtualizer.scrollToIndex(next);
    } else return;
    event.preventDefault();
  };

  return (
    <div
      ref={scroller}
      class="min-h-0 flex-1 overflow-auto overscroll-contain font-mono text-xs leading-5 outline-none [tab-size:4]"
      tabindex="0"
      role="region"
      aria-label="Changes"
      style={{ "--number": `calc(${digits()}ch + 10px)` }}
      onKeyDown={onKeyDown}
    >
      <div
        class="relative"
        style={{
          height: `${size()}px`,
          "min-width": panel.wrap ? "100%" : `max(100%, calc(${width()}ch + 2 * var(--number) + 40px))`,
        }}
      >
        <For each={items()} keyed={item => item.index}>
          {item => {
            // Rows leave the page only after the lines changed.
            const line = createMemo<PatchLine>(before => props.lines[item().index] ?? before!);
            const selected = () => item().index >= first() && item().index <= last();
            const code = () => line().kind !== "hunk" && line().kind !== "note";
            const shown = createMemo(() => {
              const current = line();
              const ranges = marks().get(current);
              const colored = spans().get(current);
              if (!colored && !ranges?.length) return undefined;
              const tokens = colored ?? [{ text: current.text, class: "" }];
              const style = current.kind === "added" ? "bg-added-strong" : "bg-removed-strong";
              return paint(tokens, ranges ?? [], style);
            });
            return (
              <div
                ref={element => virtualizer.measureElement(element)}
                data-index={item().index}
                data-line={item().index}
                class={[
                  "absolute inset-x-0 top-0 flex min-h-5",
                  {
                    "bg-added": line().kind === "added",
                    "bg-removed": line().kind === "removed",
                    "bg-control text-muted": line().kind === "hunk",
                    "text-muted italic": line().kind === "note",
                  },
                ]}
                style={{ transform: `translateY(${item().start}px)` }}
              >
                <span
                  class={[
                    "flex shrink-0 text-right text-muted select-none",
                    { "cursor-pointer": code(), "bg-selection text-fg": selected() && code() },
                  ]}
                  onPointerDown={event => onNumberDown(event, item().index)}
                  onPointerMove={onNumberMove}
                  onClick={event => onNumberTap(event, item().index)}
                >
                  <span class="w-(--number) pr-1">{code() && line().old > 0 ? line().old : ""}</span>
                  <span class="w-(--number) pr-1">{code() && line().new > 0 ? line().new : ""}</span>
                </span>
                <span class="w-5 shrink-0 text-center text-muted select-none">
                  {line().kind === "added" ? "+" : line().kind === "removed" ? "-" : ""}
                </span>
                <span
                  class={[
                    "min-w-0 flex-1 pr-3",
                    panel.wrap ? "[overflow-wrap:anywhere] whitespace-pre-wrap" : "whitespace-pre",
                    { "bg-selection": selected() && code() && range()?.native === false },
                  ]}
                >
                  <Show when={shown()} fallback={cutLine(line())}>
                    {pieces => (
                      <For each={pieces()}>{piece => <span class={piece.class || undefined}>{piece.text}</span>}</For>
                    )}
                  </Show>
                  {/* Copied text keeps its lines, also the empty ones. */}
                  {"\n"}
                </span>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}

/** Splits colored pieces further where the line changed, so that the changed parts stand out. */
function paint(tokens: readonly Span[], marks: Marks, style: string): Span[] {
  if (marks.length === 0) return tokens as Span[];
  const pieces: Span[] = [];
  let offset = 0;
  let at = 0;
  for (const token of tokens) {
    const start = offset;
    const end = offset + token.text.length;
    offset = end;
    let pos = start;
    while (pos < end) {
      while (at < marks.length && marks[at]![1] <= pos) at++;
      const mark = marks[at];
      if (!mark || mark[0] >= end) {
        pieces.push({ text: token.text.slice(pos - start), class: token.class });
        break;
      }
      if (mark[0] > pos) {
        const stop = Math.min(mark[0], end);
        pieces.push({ text: token.text.slice(pos - start, stop - start), class: token.class });
        pos = stop;
      } else {
        const stop = Math.min(mark[1], end);
        pieces.push({
          text: token.text.slice(pos - start, stop - start),
          class: token.class ? `${token.class} ${style}` : style,
        });
        pos = stop;
      }
    }
  }
  return pieces;
}

function cutLine({ kind, text }: PatchLine): string {
  if (kind === "hunk") return text ? `⋯ ${text}` : "⋯";
  return text.length > MAX_LINE ? `${text.slice(0, MAX_LINE)}…` : text;
}

/** The code of each hunk before and after the change: a language can only read whole pieces. */
function sides(lines: PatchLine[]): PatchLine[][] {
  const parts: PatchLine[][] = [];
  let before: PatchLine[] = [];
  let after: PatchLine[] = [];
  for (const line of lines) {
    if (line.kind === "hunk") parts.push((before = []), (after = []));
    // Lines longer than shown are not worth it.
    else if (line.kind === "note" || line.text.length > MAX_LINE) continue;
    else {
      if (line.kind !== "added") before.push(line);
      if (line.kind !== "removed") after.push(line);
    }
  }
  return parts;
}
