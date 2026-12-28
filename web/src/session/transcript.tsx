import { createMemo, createSignal, createStore, flush, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { createVirtualizer, type VirtualOptions } from "../lib/virtual";
import type { Item } from "../protocol.gen";
import type { Session } from "../state/host";
import { isBusy } from "../state/session-data";
import { attempt } from "../state/toast";
import { Spinner } from "../ui/spinner";
import { AssistantMessage } from "./transcript/assistant-message";
import { TranscriptContext, type TranscriptState } from "./transcript/context";
import { ImageViewer } from "./transcript/images";
import { Note } from "./transcript/notes";
import { Elapsed } from "./transcript/parts";
import { buildRows, estimateRow, type Row, sameRow, shownBlocks } from "./transcript/rows";
import { UserMessage } from "./transcript/user-message";

/** Distance from the end within which new content is followed. */
const END = 4;
/** Older messages are loaded this far before the reader gets to them. */
const PRELOAD = 1500;

/** The messages of a session. */
export function Transcript(props: { session: Session }) {
  return (
    <Show when={props.session} keyed>
      {session => <SessionTranscript session={session} />}
    </Show>
  );
}

function SessionTranscript(props: { session: Session }) {
  const session = untrack(() => props.session);
  const { data } = session;
  let scroller!: HTMLDivElement;

  const [revealed, setRevealed] = createSignal<string>();
  const [zoomed, setZoomed] = createSignal<string>();
  const [away, setAway] = createSignal(false);
  const [opened, setOpened] = createStore<Record<string, boolean>>({});
  const [full, setFull] = createStore<Record<string, Item>>({});
  const busy = createMemo(() => isBusy(data.state));
  const hasLive = createMemo(() => shownBlocks(data.live?.blocks).length > 0);

  const rows = createMemo(() => {
    const { items } = data;
    const live = hasLive() ? (data.live ?? undefined) : undefined;
    const clear = revealed();
    // Items never change once they are here, so only the length of the list is tracked.
    if (items.length === 0 && !live) return [];
    return untrack(() => buildRows(items, live, clear));
  });
  const byKey = createMemo(() => new Map(rows().map(row => [row.key, row])));

  // The composer, a question or the keyboard can shrink the view: its end stays in sight.
  let pinned = true;
  let height = 0;
  const onView = () =>
    untrack(() => {
      if (scroller.clientHeight === height) pinned = virtualizer.isAtEnd();
      setAway(virtualizer.getDistanceFromEnd() > 80);
      const more = data.hasMore && (revealed() !== undefined || !data.items.some(item => item.kind === "clear"));
      if (more && (virtualizer.scrollOffset ?? 0) < PRELOAD) void session.loadMore();
    });
  /** Count and keys come from the same list, also when `rows` has moved on. */
  const virtualOptions = (list: Row[]): VirtualOptions => ({
    count: list.length,
    getScrollElement: () => scroller,
    getItemKey: index => list[index]!.key,
    estimateSize: index => untrack(() => estimateRow(list[index], scroller.clientWidth)),
    initialOffset: () => Math.max(0, virtualizer.getTotalSize() - scroller.clientHeight),
    anchorTo: "end",
    followOnAppend: true,
    scrollEndThreshold: END,
    overscan: 6,
    paddingStart: 16,
    paddingEnd: 44,
  });
  const { virtualizer, items: visible, size } = createVirtualizer(() => virtualOptions(rows()), onView);
  onSettled(() => {
    const observer = new ResizeObserver(() => {
      height = scroller.clientHeight;
      if (pinned) scroller.scrollTop = scroller.scrollHeight;
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  });
  const keys = createMemo(() => visible().map(item => String(item.key)));

  /** Changes the height of a row while `anchor` stays where it is, even at the end of the list. */
  function keepInPlace(anchor: Element, change: () => void): void {
    const row = anchor.closest<HTMLElement>("[data-index]");
    const before = anchor.getBoundingClientRect().top;
    change();
    flush();
    if (!row?.isConnected || !anchor.isConnected) return;
    virtualizer.options.scrollEndThreshold = -Infinity;
    virtualizer.resizeItem(Number(row.dataset.index), row.offsetHeight);
    virtualizer.options.scrollEndThreshold = END;
    flush();
    scroller.scrollTop += anchor.getBoundingClientRect().top - before;
  }

  const state: TranscriptState = {
    session,
    busy,
    atEnd: () => virtualizer.isAtEnd(),
    isOpen: (key, initial = false) => opened[key] ?? initial,
    setOpen(key, open, anchor) {
      const change = () => setOpened(draft => void (draft[key] = open));
      if (!anchor) return change();
      keepInPlace(anchor, change);
      if (!open) return;
      // What opened below the edge comes into view, as far as its header stays there.
      const view = scroller.getBoundingClientRect();
      const hidden = anchor.parentElement!.getBoundingClientRect().bottom + 8 - view.bottom;
      if (hidden > 0)
        scroller.scrollTop += Math.min(hidden, Math.max(0, anchor.getBoundingClientRect().top - view.top - 8));
    },
    full,
    async loadFull(itemId, anchor) {
      const item = await attempt(session.call<Item>("item", { itemId }));
      if (item) keepInPlace(anchor, () => setFull(draft => void (draft[itemId] = item)));
    },
    zoom: url => setZoomed(url),
    revealed: () => revealed() !== undefined,
    reveal: id => setRevealed(id),
  };

  return (
    <TranscriptContext value={state}>
      <div class="relative min-h-0 flex-1">
        <div
          ref={scroller}
          class="absolute inset-0 overflow-x-hidden overflow-y-auto overscroll-contain [overflow-anchor:none]"
          tabindex="0"
          role="region"
          aria-label="Conversation"
          onScroll={onView}
        >
          <div class="relative" style={{ height: `${size()}px` }}>
            <div class="absolute inset-x-0" style={{ top: `${visible()[0]?.start ?? 0}px` }}>
              <For each={keys()}>
                {(key, position) => (
                  <div data-index={visible()[position()]?.index} ref={virtualizer.measureElement}>
                    <RowView rowKey={key} rows={byKey()} />
                  </div>
                )}
              </For>
            </div>
            <Activity />
          </div>
        </div>
        <Show when={session.loadingMore()}>
          <div class="absolute inset-x-0 top-2 flex justify-center">
            <span class="flex rounded-full border border-line bg-raised p-1.5 text-muted">
              <Spinner />
            </span>
          </div>
        </Show>
        <Show when={away()}>
          <button
            type="button"
            class="absolute bottom-2 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-raised px-3 text-xs shadow-md hover:bg-control touch:h-11 touch:px-4"
            onClick={() => virtualizer.scrollToEnd()}
          >
            <span class="icon-[carbon--arrow-down] size-4" aria-hidden="true" />
            Jump to bottom
          </button>
        </Show>
        <ImageViewer url={zoomed()} onClose={() => setZoomed(undefined)} />
      </div>
    </TranscriptContext>
  );

  /** What the agent is doing, in the space kept free after the last row. */
  function Activity() {
    const started = () => data.items.findLast(item => item.kind === "user" || item.kind === "continue")?.time;
    return (
      <Show when={data.state.activity || data.state.status === "working" || data.state.status === "starting"}>
        <div class="absolute inset-x-0 bottom-2 h-8">
          <div class="mx-auto flex h-full max-w-chat items-center gap-2 px-3 text-xs text-muted" role="status">
            <Spinner class="size-3.5 shrink-0" />
            <span class="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" title={data.state.activity}>
              {data.state.activity || (data.state.status === "starting" ? "Starting" : "Working")}
            </span>
            <Show when={!data.state.activity && data.state.status === "working" && started()}>
              {since => <Elapsed since={since()} />}
            </Show>
          </div>
        </div>
      </Show>
    );
  }
}

function RowView(props: { rowKey: string; rows: Map<string, Row> }) {
  // A row that is about to leave the page keeps its content until then.
  const row = createMemo<Row>(before => props.rows.get(props.rowKey) ?? before!, { equals: sameRow });
  const kind = () => row().item?.kind ?? "assistant";
  return (
    <div
      class={[
        "mx-auto max-w-chat px-3",
        kind() === "user" ? "pt-5 pb-1" : row().first || kind() !== "assistant" ? "py-1.5" : "py-0.5",
      ]}
    >
      <Switch fallback={<Note item={row().item!} />}>
        <Match when={kind() === "assistant"}>
          <AssistantMessage row={row()} />
        </Match>
        <Match when={kind() === "user"}>
          <UserMessage item={row().item!} />
        </Match>
      </Switch>
    </div>
  );
}
