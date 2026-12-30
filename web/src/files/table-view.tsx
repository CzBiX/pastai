import { createEffect, createMemo, For, Show } from "solid-js";
import { parseCsv } from "../lib/csv";
import { createVirtualizer } from "../lib/virtual";
import { widthOf } from "./diff-view";
import { panel } from "./panel-state";

/** Height of a row with one line. */
const ROW = 29;
/** More columns than this would make scrolling slow: they are not virtual. */
const MAX_COLUMNS = 200;
/** The widest column, in characters. */
const MAX_WIDTH = 48;
/** How much of a cell is in the page when only its first line shows. */
const MAX_CELL = 500;

const CELL = "min-w-0 border-r border-b border-line px-2 py-1";

/** Delimiter-separated text as a table, whose first record is the header. */
export function TableView(props: { text: string; delimiter: string | undefined }) {
  let scroller!: HTMLDivElement;
  const records = createMemo(() => parseCsv(props.text, props.delimiter));
  const count = () => Math.max(0, records().length - 1);
  const columnCount = createMemo(() => records().reduce((max, record) => Math.max(max, record.length), 0));
  const columns = createMemo(() => Array.from({ length: Math.min(columnCount(), MAX_COLUMNS) }, (_, index) => index));
  const template = createMemo(() => {
    const widths = columns().map(column => {
      let width = 3;
      for (const record of records()) {
        const text = record[column] ?? "";
        // A character is at most two wide, but for tabs: most cells need no closer look.
        if (width < MAX_WIDTH && text.length * 2 > width) width = Math.max(width, widthOf(text));
      }
      return `calc(${Math.min(width + 1, MAX_WIDTH)}ch + 17px)`;
    });
    return [`calc(${String(count()).length}ch + 17px)`, ...widths].join(" ");
  });
  const { virtualizer, items, size } = createVirtualizer(() => ({
    count: count(),
    getScrollElement: () => scroller,
    estimateSize: () => ROW,
    overscan: 10,
  }));
  createEffect(
    () => [panel.wrap, template()],
    () => virtualizer.measure(),
  );

  return (
    <>
      <Show when={columnCount() > MAX_COLUMNS}>
        <p class="shrink-0 border-b border-line px-3 py-1 text-xs text-muted">
          The first {MAX_COLUMNS} of {columnCount().toLocaleString()} columns are shown.
        </p>
      </Show>
      <div
        ref={scroller}
        class="min-h-0 flex-1 overflow-auto overscroll-contain text-xs leading-5 outline-none"
        tabindex="0"
        role="region"
        aria-label="Preview"
      >
        <Show
          when={records().length > 0}
          fallback={<p class="p-6 text-center text-sm text-muted">The file is empty.</p>}
        >
          <div
            class="w-max tabular-nums"
            role="table"
            aria-label="Table"
            aria-rowcount={records().length}
            aria-colcount={columnCount() + 1}
            style={{ "--columns": template() }}
          >
            <div class="sticky top-0 z-2" role="rowgroup">
              <div class="grid grid-cols-(--columns) bg-control" role="row" aria-rowindex={1}>
                <span class={[CELL, "sticky left-0 bg-control"]} role="columnheader" aria-label="Row" />
                <For each={columns()}>{column => <Cell text={records()[0]?.[column] ?? ""} role="columnheader" />}</For>
              </div>
            </div>
            <div class="relative" role="rowgroup" style={{ height: `${size()}px` }}>
              <For each={items()} keyed={item => item.index}>
                {item => (
                  <div
                    ref={element => virtualizer.measureElement(element)}
                    data-index={item().index}
                    class="absolute top-0 left-0 grid grid-cols-(--columns)"
                    role="row"
                    aria-rowindex={item().index + 2}
                    style={{ transform: `translateY(${item().start}px)` }}
                  >
                    <span
                      class={[CELL, "sticky left-0 z-1 bg-raised text-right text-muted select-none"]}
                      role="rowheader"
                    >
                      {item().index + 1}
                    </span>
                    <For each={columns()}>
                      {column => <Cell text={records()[item().index + 1]?.[column] ?? ""} role="cell" />}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>
      </div>
    </>
  );
}

function Cell(props: { text: string; role: "cell" | "columnheader" }) {
  return (
    <span
      class={[
        CELL,
        panel.wrap ? "[overflow-wrap:anywhere] whitespace-pre-wrap" : "truncate",
        // Not on the row: its font decides how wide the columns are.
        { "font-semibold": props.role === "columnheader" },
      ]}
      role={props.role}
      title={!panel.wrap && (props.text.length > MAX_WIDTH / 2 || props.text.includes("\n")) ? props.text : undefined}
    >
      {panel.wrap ? props.text : props.text.slice(0, MAX_CELL)}
    </span>
  );
}
