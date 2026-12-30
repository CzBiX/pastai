import { createEffect, createMemo, createSignal, createStore, flush, For, Show, untrack } from "solid-js";
import { RequestError } from "../lib/connection";
import { insidePath, joinPath } from "../lib/path";
import { createVirtualizer } from "../lib/virtual";
import type { FileListResult, GitChangeKind } from "../protocol.gen";
import { keepTab, openFile } from "../state/app";
import type { Host } from "../state/host";
import { fileTab } from "../state/layout";
import { isTouch } from "../state/ui";
import { CHANGE_LOOKS } from "./change-looks";
import { createRefresh } from "./refresh";
import { type TreeRow, treeRows, type TreeState } from "./tree";

type Tree = ReturnType<typeof createTree>;
/** What is open stays so while the panel is closed or shows another directory. */
const trees = new WeakMap<Host, Tree>();

function createTree() {
  const [state, setState] = createStore<TreeState>({ listings: {}, expanded: {} });
  return {
    state,
    change: (change: (state: TreeState) => void) =>
      setState(draft => {
        change(draft);
      }),
  };
}

function treeOf(host: Host): Tree {
  let tree = trees.get(host);
  if (!tree) trees.set(host, (tree = createTree()));
  return tree;
}

/** The files below a directory. Directories are listed when they come into view. */
export function FileTree(props: {
  host: Host;
  cwd: string;
  /** What git says about files, by absolute path. */
  changes: ReadonlyMap<string, GitChangeKind>;
  /** Absolute path of the file in front. */
  current: string | undefined;
  onOpen: () => void;
}) {
  const tree = createMemo(() => untrack(() => treeOf(props.host)));
  const [active, setActive] = createSignal("");
  let scroller!: HTMLDivElement;
  /** Listings older than this are loaded again once they are in view. */
  let generation = 0;
  const loaded = new Map<string, number>();
  const loading = new Set<string>();

  const rows = createMemo(() => treeRows(tree().state, props.cwd));
  const rowHeight = () => (isTouch() ? 36 : 26);
  const { virtualizer, items, size } = createVirtualizer(() => {
    const height = rowHeight();
    return {
      count: rows().length,
      getScrollElement: () => scroller,
      estimateSize: () => height,
      overscan: 10,
      paddingEnd: 12,
    };
  });
  const visible = createMemo(() => items().flatMap(item => rows()[item.index] ?? []));
  const dirs = createMemo(() => [...new Set([props.cwd, ...visible().map(row => row.parent)])], {
    equals: (a, b) => a.length === b.length && a.every((dir, index) => dir === b[index]),
  });
  /** Directories that hold a change, as far up as the one shown. */
  const changedDirs = createMemo(() => {
    const found = new Set<string>();
    for (const path of props.changes.keys()) {
      for (let dir = joinPath(path, ".."); insidePath(props.cwd, dir) && !found.has(dir); dir = joinPath(dir, ".."))
        found.add(dir);
    }
    return found;
  });

  async function load(dir: string): Promise<void> {
    if (loading.has(dir)) return;
    loading.add(dir);
    loaded.set(dir, generation);
    const { state, change } = untrack(tree);
    try {
      const { entries, truncated = false } = await untrack(() => props.host).request<FileListResult>("files.list", {
        cwd: dir,
        path: "",
      });
      const before = untrack(() => state.listings[dir]);
      if (!before || before.error || JSON.stringify(before.entries) !== JSON.stringify(entries))
        change(draft => void (draft.listings[dir] = { entries, truncated }));
    } catch (error) {
      if (error instanceof RequestError && error.code !== "disconnected")
        change(draft => void (draft.listings[dir] = { entries: [], truncated: false, error: error.message }));
    } finally {
      loading.delete(dir);
    }
  }
  createRefresh(
    () => ({ host: props.host, cwd: props.cwd }),
    async () => {
      generation++;
      await Promise.all(untrack(dirs).map(load));
    },
  );
  createEffect(dirs, list => {
    for (const dir of list) if ((loaded.get(dir) ?? 0) < generation) void load(dir);
  });

  const toggle = (path: string, open: boolean) =>
    tree().change(draft => {
      if (open) draft.expanded[path] = true;
      else delete draft.expanded[path];
    });
  const act = (row: TreeRow) => {
    setActive(row.path);
    if (row.entry?.kind === "directory") toggle(row.path, !row.expanded);
    else if (row.entry) {
      openFile(props.host.id, props.cwd, row.path);
      props.onOpen();
    }
  };

  const isActive = (row: TreeRow) => row.entry !== undefined && row.path === (active() || props.current);
  const onKeyDown = (event: KeyboardEvent) => {
    const list = rows().filter(row => row.entry);
    const at = list.findIndex(isActive);
    const row = list[at];
    let next: TreeRow | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = list[at + 1];
        break;
      case "ArrowUp":
        next = list[Math.max(0, at - 1)];
        break;
      case "Home":
        next = list[0];
        break;
      case "End":
        next = list.at(-1);
        break;
      case "ArrowRight":
        if (row?.entry?.kind !== "directory") break;
        if (row.expanded) next = list[at + 1];
        else toggle(row.path, true);
        break;
      case "ArrowLeft":
        if (row?.expanded) toggle(row.path, false);
        else next = list.find(other => other.path === row?.parent);
        break;
      case "Enter":
      case " ":
        if (row) act(row);
        break;
      default:
        return;
    }
    event.preventDefault();
    if (!next) return;
    setActive(next.path);
    virtualizer.scrollToIndex(rows().indexOf(next));
    flush();
  };

  return (
    <div
      ref={scroller}
      role="tree"
      aria-label="Files"
      tabindex="0"
      aria-activedescendant={visible().some(isActive) ? rowId(active() || (props.current ?? "")) : undefined}
      class="group/tree min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain outline-none"
      onKeyDown={onKeyDown}
    >
      <div class="relative" style={{ height: `${size()}px` }}>
        <div class="absolute inset-x-0 px-1" style={{ top: `${items()[0]?.start ?? 0}px` }}>
          <For each={visible()} keyed={row => (row.entry ? row.path : `${row.path}/`)}>
            {row => (
              <Show
                when={row().entry}
                fallback={
                  <p
                    class="flex items-center truncate text-xs text-muted"
                    style={{ height: `${rowHeight()}px`, "padding-left": `${row().depth * 12 + 28}px` }}
                    title={row().note}
                  >
                    {row().note}
                  </p>
                }
              >
                {entry => {
                  const kind = () => props.changes.get(row().path);
                  const color = () =>
                    kind()
                      ? CHANGE_LOOKS[kind()!].color
                      : entry().kind === "directory" && changedDirs().has(row().path)
                        ? CHANGE_LOOKS.modified.color
                        : "";
                  return (
                    <div
                      id={rowId(row().path)}
                      role="treeitem"
                      aria-level={row().depth + 1}
                      aria-expanded={entry().kind === "directory" ? (row().expanded ? "true" : "false") : undefined}
                      aria-selected={row().path === props.current ? "true" : "false"}
                      title={row().path}
                      class={[
                        "flex cursor-pointer items-center gap-1.5 rounded-md pr-2 select-none",
                        row().path === props.current
                          ? "bg-control-strong/60 hover:bg-control-strong/80 active:bg-control-strong"
                          : "hover:bg-hover",
                        color(),
                        {
                          "opacity-50": entry().ignored === true,
                          "group-focus-visible/tree:outline-2 group-focus-visible/tree:-outline-offset-1 group-focus-visible/tree:outline-accent-text":
                            isActive(row()),
                        },
                      ]}
                      style={{ height: `${rowHeight()}px`, "padding-left": `${row().depth * 12 + 4}px` }}
                      onClick={() => act(row())}
                      onDblClick={() =>
                        entry().kind !== "directory" && keepTab(fileTab(props.host.id, props.cwd, row().path))
                      }
                    >
                      <span
                        class={[
                          "size-3.5 shrink-0 text-muted transition-transform duration-100",
                          {
                            "icon-[carbon--chevron-right]": entry().kind === "directory",
                            "rotate-90": row().expanded === true,
                          },
                        ]}
                        aria-hidden="true"
                      />
                      <span
                        class={[
                          "size-4 shrink-0 text-muted",
                          entry().kind === "directory" ? "icon-[carbon--folder]" : "icon-[carbon--document]",
                        ]}
                        aria-hidden="true"
                      />
                      <span class="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <span class="min-w-0 flex-1 truncate">{entry().name}</span>
                        <Show when={entry().symlink}>
                          <span
                            class="icon-[carbon--link] size-3.5 shrink-0 self-center text-muted"
                            role="img"
                            aria-label="Link"
                          />
                        </Show>
                        <Show when={kind()}>
                          {change => (
                            <span class="w-3 shrink-0 text-center text-xs" title={CHANGE_LOOKS[change()].label}>
                              {CHANGE_LOOKS[change()].letter}
                            </span>
                          )}
                        </Show>
                      </span>
                    </div>
                  );
                }}
              </Show>
            )}
          </For>
        </div>
      </div>
    </div>
  );
}

const rowId = (path: string): string => `file-${encodeURIComponent(path)}`;
