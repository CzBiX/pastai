import { createMemo, createSignal, createStore, flush, For, Match, onSettled, Show, Switch, untrack } from "solid-js";
import { createVirtualizer, type VirtualOptions } from "../lib/virtual";
import type { Block, Item } from "../protocol.gen";
import type { Session } from "../state/host";
import { isBusy } from "../state/session-data";
import { attempt } from "../state/toast";
import { Spinner } from "../ui/spinner";
import { BranchSwitches } from "./transcript/branch-switch";
import { AssistantMessage } from "./transcript/assistant-message";
import { TranscriptContext, type TranscriptState } from "./transcript/context";
import { ImageViewer } from "./transcript/images";
import { Note } from "./transcript/notes";
import { Elapsed } from "./transcript/parts";
import { buildRows, estimateRow, lastCall, type Row, sameRow, shownBlocks } from "./transcript/rows";
import { speed } from "./transcript/text";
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
  // Text added to a block does not change the list.
  const liveBlocks = createMemo<Block[]>(() => shownBlocks(data.live?.blocks), {
    equals: (a, b) => a.length === b.length && a.every((block, index) => block === b[index]),
  });
  /** How the streamed message starts decides whether it gets a row of its own. */
  const liveStart = createMemo(() => liveBlocks()[0]?.type);

  const rows = createMemo<Row[]>((before = []) => {
    const { items } = data;
    const live = liveStart() ? (data.live ?? undefined) : undefined;
    const clear = revealed();
    // Items never change once they are here, so only the length of the list is tracked.
    if (items.length === 0 && !live) return [];
    return untrack(() => buildRows(items, live, clear, new Set(before.map(row => row.key))));
  });
  const byKey = createMemo(() => new Map(rows().map(row => [row.key, row])));

  // The composer, a question or the keyboard can shrink the view: its end stays in sight.
  // Only moving up or opening something leaves the end: when the messages grow while the
  // view shrinks, the virtualizer loses it.
  let pinned = true;
  let height = 0;
  let top = 0;
  /** A row changes its height in place. */
  let holding = false;
  // Measured, as the virtualizer hears of a scroll only later.
  const atEnd = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= END;
  const toEnd = () => {
    if (!atEnd()) scroller.scrollTop = scroller.scrollHeight;
  };
  const onView = () =>
    untrack(() => {
      if (placing) place(placing);
      if (scroller.clientHeight === height && !holding) {
        if (pinned && !placing && scroller.scrollTop >= top) toEnd();
        else pinned = atEnd();
        top = scroller.scrollTop;
      }
      setAway(!pinned && virtualizer.getDistanceFromEnd() > 80);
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
    paddingEnd: 16,
  });
  const { virtualizer, items: visible, size } = createVirtualizer(() => virtualOptions(rows()), onView);
  onSettled(() => {
    const observer = new ResizeObserver(() => {
      height = scroller.clientHeight;
      if (pinned) toEnd();
      top = scroller.scrollTop;
    });
    observer.observe(scroller);
    return () => observer.disconnect();
  });

  const latestCall = createMemo(() => {
    const live = liveBlocks();
    const list = rows();
    return untrack(() => lastCall(list, live));
  });
  const keys = createMemo(() => visible().map(item => String(item.key)));

  /** Changes the height of a row while `anchor` stays where it is, even at the end of the list. */
  function keepInPlace(anchor: Element, change: () => void): void {
    const row = anchor.closest<HTMLElement>("[data-index]");
    const before = anchor.getBoundingClientRect().top;
    holding = true;
    change();
    flush();
    if (!row?.isConnected || !anchor.isConnected) {
      holding = false;
      return;
    }
    virtualizer.options.scrollEndThreshold = -Infinity;
    virtualizer.resizeItem(Number(row.dataset.index), row.offsetHeight);
    virtualizer.options.scrollEndThreshold = END;
    flush();
    scroller.scrollTop += anchor.getBoundingClientRect().top - before;
    holding = false;
    top = scroller.scrollTop;
    pinned = atEnd();
  }

  const [switching, setSwitching] = createSignal(false);
  /** The branch switch to keep at this height while the branch behind it is replaced. */
  let placing: { id: string; top: number } | undefined;
  const branchSwitch = (id: string) => scroller.querySelector<HTMLElement>(`[data-branch="${CSS.escape(id)}"]`);
  const heightOf = (element: Element) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  function place({ id, top }: { id: string; top: number }): void {
    const shown = branchSwitch(id);
    if (shown) {
      scroller.scrollTop += heightOf(shown) - top;
      return;
    }
    const index = rows().findIndex(row => row.forks.some(item => item.id === id));
    const start = index < 0 ? undefined : virtualizer.getOffsetForIndex(index, "start")?.[0];
    if (start !== undefined) scroller.scrollTop = start - top;
  }
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

  async function switchBranch(itemId: string, button: HTMLElement): Promise<void> {
    if (placing) return;
    const focused = document.activeElement === button;
    const label = button.ariaLabel;
    placing = { id: itemId, top: heightOf(button.closest("[data-branch]")!) };
    setSwitching(true);
    await attempt(session.call("switchBranch", { itemId }));
    // The new rows are measured first.
    await nextFrame();
    await nextFrame();
    placing = undefined;
    setSwitching(false);
    flush();
    if (!focused || document.activeElement !== document.body) return;
    const controls = [...(branchSwitch(itemId)?.querySelectorAll("button") ?? [])].filter(control => !control.disabled);
    (controls.find(control => control.ariaLabel === label) ?? controls[0])?.focus({ preventScroll: true });
  }

  const state: TranscriptState = {
    session,
    busy,
    locked: () =>
      busy() ||
      session.sending() !== undefined ||
      data.state.status === "starting" ||
      data.state.heldElsewhere === true,
    liveBlocks,
    latestCall,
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
    switching,
    switchBranch,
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
            Jump to latest
          </button>
        </Show>
        <ImageViewer url={zoomed()} onClose={() => setZoomed(undefined)} />
      </div>
      <Activity />
    </TranscriptContext>
  );

  /** What the agent is doing, below the messages so that it stays in sight; a finished turn shows its time itself. */
  function Activity() {
    const doing = () => data.state.activity || data.state.intent;
    const started = () => data.items.findLast(item => item.turn)?.turn!.startedAt;
    return (
      <Show when={data.state.activity || data.state.status === "working" || data.state.status === "starting"}>
        <div data-activity class="mx-auto mb-1 h-10 w-full max-w-chat shrink-0 px-3">
          <div class="flex h-full items-center gap-2 border-t border-line text-sm" role="status">
            <Spinner class="shrink-0 text-status-working" />
            <span class="line-clamp-2 min-w-0 [overflow-wrap:anywhere]" title={doing()}>
              {doing() || (data.state.status === "starting" ? "Starting" : "Working")}
            </span>
            <Show when={!data.state.activity && data.state.status === "working" && started()}>
              {since => <Elapsed since={since()} />}
            </Show>
            <Show when={!data.state.activity && data.state.status === "working" && data.rate}>
              {rate => (
                // Not announced: it changes every second.
                <span class="shrink-0 whitespace-nowrap tabular-nums" title="Generation speed" aria-hidden="true">
                  {speed(rate())}
                </span>
              )}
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
      <Switch
        fallback={
          <>
            <Note item={row().item!} />
            <Show when={row().forks.length > 0}>
              <div class="flex justify-center">
                <BranchSwitches items={row().forks} />
              </div>
            </Show>
          </>
        }
      >
        <Match when={kind() === "assistant"}>
          <AssistantMessage row={row()} />
        </Match>
        <Match when={kind() === "user"}>
          <UserMessage row={row()} />
        </Match>
      </Switch>
    </div>
  );
}
