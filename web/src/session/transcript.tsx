import {
  createEffect,
  createMemo,
  createSignal,
  createStore,
  flush,
  For,
  Match,
  onSettled,
  Show,
  Switch,
  untrack,
} from "solid-js";
import { createVirtualizer, type VirtualOptions } from "../lib/virtual";
import type { Block, Item, SessionImage } from "../protocol.gen";
import type { Session } from "../state/host";
import { isBusy, isReadOnly } from "../state/session-data";
import { attempt, showToast } from "../state/toast";
import { Spinner } from "../ui/spinner";
import { BranchSwitches } from "./transcript/branch-switch";
import { AssistantMessage } from "./transcript/assistant-message";
import { TranscriptContext, type TranscriptState } from "./transcript/context";
import { Note, RunningShell } from "./transcript/notes";
import {
  buildParts,
  buildRows,
  estimateRow,
  lastCall,
  type Row,
  sameRow,
  shellRows,
  shownBlocks,
} from "./transcript/rows";
import { groupId } from "./transcript/tool-group";
import { UserMessage } from "./transcript/user-message";

/** Distance from the end within which new content is followed. */
const END = 4;
/** Where the header of a tool call goes when its image is looked up. */
const TARGET_TOP = 24;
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

  const recorded = createMemo<Row[]>((before = []) => {
    const { items } = data;
    const live = liveStart() ? (data.live ?? undefined) : undefined;
    const clear = revealed();
    // Items never change once they are here, so only the length of the list is tracked.
    if (items.length === 0 && !live) return [];
    return untrack(() => buildRows(items, live, clear, new Set(before.map(row => row.key))));
  });
  // Output changes a command in place, which does not change the list.
  const shells = createMemo(() => data.shells.map(({ id }) => id), {
    equals: (a, b) => a.length === b.length && a.every((id, index) => id === b[index]),
  });
  const rows = createMemo<Row[]>(() => [...recorded(), ...shellRows(shells())]);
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
    const list = recorded();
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
  /** What to keep at a height while the rows around it change. */
  interface Placing {
    find: () => HTMLElement | null;
    /** Its row, for when it is not on the page. */
    isIn: (row: Row) => boolean;
    top: number;
  }
  let placing: Placing | undefined;
  const branchSwitch = (id: string) => scroller.querySelector<HTMLElement>(`[data-branch="${CSS.escape(id)}"]`);
  const heightOf = (element: Element) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
  function place({ find, isIn, top }: Placing): void {
    const shown = find();
    if (shown) {
      scroller.scrollTop += heightOf(shown) - top;
      return;
    }
    const index = rows().findIndex(isIn);
    const start = index < 0 ? undefined : virtualizer.getOffsetForIndex(index, "start")?.[0];
    if (start !== undefined) scroller.scrollTop = start - top;
  }
  const nextFrame = () => new Promise(resolve => requestAnimationFrame(resolve));

  async function switchBranch(itemId: string, button: HTMLElement): Promise<void> {
    if (placing) return;
    const focused = document.activeElement === button;
    const label = button.ariaLabel;
    placing = {
      find: () => branchSwitch(itemId),
      isIn: row => row.forks.some(item => item.id === itemId),
      top: heightOf(button.closest("[data-branch]")!),
    };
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

  /** Scrolls to the tool call or message with an image, and opens what hides it. */
  async function showImage({ itemId, toolCallId, kind }: SessionImage, isCurrent: () => boolean): Promise<void> {
    await nextFrame();
    await attempt(session.loadBackTo(itemId));
    if (!isCurrent()) return;
    const at = data.items.findIndex(item => item.id === itemId);
    if (at < 0) {
      if (!data.hasMore) showToast("warning", "The image is no longer in the conversation");
      return;
    }
    const clear = data.items.findLast((item, index) => item.kind === "clear" && index > at);
    if (clear) setRevealed(data.items.findLast(item => item.kind === "clear")!.id);
    flush();
    const isIn = (row: Row) => row.item?.id === itemId || row.messages.some(({ item }) => item?.id === itemId);
    const row = rows().find(isIn);
    if (!row) return;
    setOpened(draft => {
      if (kind === "custom") draft[itemId] = true;
      if (!toolCallId) return;
      draft[toolCallId] = true;
      const parts = buildParts(row.messages, ({ item }) => shownBlocks(item?.blocks));
      const group = parts.find(part => part.some(({ id }) => id === toolCallId));
      if (group) draft[groupId(group[0]!)] = true;
    });
    const find = () =>
      scroller.querySelector<HTMLElement>(
        toolCallId ? `[data-call="${CSS.escape(toolCallId)}"]` : `[data-index="${rows().findIndex(isIn)}"]`,
      );
    const mine: Placing = { find, isIn, top: TARGET_TOP };
    placing = mine;
    // Rows get their real height only on the page, which moves what is below them.
    let before: number | undefined;
    for (let still = 0, frames = 0; still < 3 && frames < 60 && isCurrent() && placing === mine; frames++) {
      place(mine);
      await nextFrame();
      const shown = find();
      const now = shown ? heightOf(shown) : undefined;
      still = now !== undefined && now === before ? still + 1 : 0;
      before = now;
    }
    if (placing !== mine) return;
    placing = undefined;
    const shown = find();
    (toolCallId ? shown?.firstElementChild : shown)?.animate(
      [{ backgroundColor: "var(--color-selection)", borderRadius: "6px" }, { borderRadius: "6px" }],
      { duration: 2000, easing: "ease-in" },
    );
  }
  createEffect(session.target, target => {
    if (!target) return;
    let current = true;
    void showImage(target, () => current).then(() => current && session.goTo(undefined));
    return () => (current = false);
  });

  const state: TranscriptState = {
    session,
    busy,
    locked: () =>
      busy() || session.sending() !== undefined || data.state.status === "starting" || isReadOnly(data.state),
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
            class="absolute bottom-2 left-1/2 flex h-8 -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-raised px-3 text-xs shadow-md hover:bg-control-strong touch:h-9 touch:px-3.5"
            onClick={() => virtualizer.scrollToEnd()}
          >
            <span class="icon-[carbon--arrow-down] size-4" aria-hidden="true" />
            Jump to latest
          </button>
        </Show>
      </div>
    </TranscriptContext>
  );
}

function RowView(props: { rowKey: string; rows: Map<string, Row> }) {
  // A row that is about to leave the page keeps its content until then.
  const row = createMemo<Row>(before => props.rows.get(props.rowKey) ?? before!, { equals: sameRow });
  const kind = () => row().item?.kind ?? (row().shell ? "shell" : "assistant");
  return (
    <div
      class={[
        "mx-auto max-w-chat px-3",
        kind() === "user" ? "pt-5 pb-1" : kind() !== "assistant" ? "py-1.5" : row().first && "pt-1.5",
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
        <Match when={row().shell}>{id => <RunningShell id={id()} />}</Match>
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
