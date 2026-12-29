import { createMemo, For, Show } from "solid-js";
import { joinPath } from "../lib/path";
import { createVirtualizer } from "../lib/virtual";
import type { GitChange, GitStatus } from "../protocol.gen";
import { keepTab, openFile } from "../state/app";
import type { Host } from "../state/host";
import { fileTab } from "../state/layout";
import { isTouch } from "../state/ui";
import { Menu } from "../ui/menu";
import { CHANGE_LOOKS } from "./change-looks";
import { changePanel } from "./panel-state";

/** What changed in the repository of a directory. */
export function Changes(props: {
  host: Host;
  cwd: string;
  status: GitStatus;
  /** Absolute path of the file in front. */
  current: string | undefined;
  onOpen: () => void;
}) {
  const sums = createMemo(() => {
    let [added, removed] = [0, 0];
    for (const change of props.status.changes) {
      added += change.added ?? 0;
      removed += change.removed ?? 0;
    }
    return { added, removed };
  });
  const baseName = () =>
    props.status.base === "branch" ? `Since ${props.status.defaultBranch}` : "Uncommitted changes";
  return (
    <Show
      when={props.status.repository}
      fallback={<p class="p-6 text-center text-muted">This directory is not in a git repository.</p>}
    >
      <div class="shrink-0 border-b border-line px-3 pb-2">
        <p class="flex min-h-7 items-center gap-1.5">
          <span class="icon-[carbon--branch] size-4 shrink-0 text-muted" aria-hidden="true" />
          <span class="min-w-0 truncate" title={props.status.upstream && `Upstream: ${props.status.upstream}`}>
            {props.status.branch || `Detached at ${props.status.commit}`}
          </span>
          <Show when={props.status.ahead}>
            {count => (
              <span class="shrink-0 text-xs text-muted" title={`${count()} commits not in ${props.status.upstream}`}>
                ↑{count()}
              </span>
            )}
          </Show>
          <Show when={props.status.behind}>
            {count => (
              <span class="shrink-0 text-xs text-muted" title={`${count()} new commits in ${props.status.upstream}`}>
                ↓{count()}
              </span>
            )}
          </Show>
        </p>
        <div class="flex min-h-7 items-center gap-2 text-xs text-muted touch:min-h-11">
          <Show when={props.status.defaultBranch} fallback={<span class="min-w-0 flex-1 truncate">{baseName()}</span>}>
            {branch => (
              <div class="flex min-w-0 flex-1">
                <Menu
                  label="Compare with"
                  items={[
                    {
                      label: "Uncommitted changes",
                      checked: props.status.base !== "branch",
                      onSelect: () => changePanel(state => void (state.base = "head")),
                    },
                    {
                      label: `Since ${branch()}`,
                      description: `Everything since the branch left ${branch()}`,
                      checked: props.status.base === "branch",
                      onSelect: () => changePanel(state => void (state.base = "branch")),
                    },
                  ]}
                  class="-ml-1.5 inline-flex h-7 min-w-0 items-center gap-1 rounded-md px-1.5 hover:bg-control hover:text-fg touch:h-11"
                >
                  <span class="truncate">{baseName()}</span>
                  <span class="icon-[carbon--chevron-down] size-3.5 shrink-0" aria-hidden="true" />
                </Menu>
              </div>
            )}
          </Show>
          <Counts added={sums().added} removed={sums().removed} />
        </div>
      </div>
      <Show when={props.status.changes.length > 0} fallback={<p class="p-6 text-center text-muted">No changes</p>}>
        <ChangeList {...props} />
      </Show>
    </Show>
  );
}

function Counts(props: { added?: number; removed?: number }) {
  return (
    <span class="shrink-0 text-xs tabular-nums">
      <Show when={props.added}>{count => <span class="text-accent-text">+{count()}</span>}</Show>{" "}
      <Show when={props.removed}>{count => <span class="text-danger">−{count()}</span>}</Show>
    </span>
  );
}

function ChangeList(props: {
  host: Host;
  cwd: string;
  status: GitStatus;
  current: string | undefined;
  onOpen: () => void;
}) {
  let scroller!: HTMLDivElement;
  const { items, size } = createVirtualizer(() => {
    const height = isTouch() ? 44 : 28;
    return {
      count: props.status.changes.length,
      getScrollElement: () => scroller,
      estimateSize: () => height,
      overscan: 10,
    };
  });
  const visible = createMemo(() => items().flatMap(item => props.status.changes[item.index] ?? []));
  const pathOf = (change: GitChange) => joinPath(props.status.root!, change.path);
  return (
    <div ref={scroller} class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
      <div class="relative" style={{ height: `${size()}px` }}>
        <ul class="absolute inset-x-0 px-1" style={{ top: `${items()[0]?.start ?? 0}px` }} aria-label="Changed files">
          <For each={visible()} keyed={change => change.path}>
            {change => {
              const look = () => CHANGE_LOOKS[change().kind];
              const cut = () => change().path.lastIndexOf("/");
              return (
                <li>
                  <button
                    type="button"
                    title={
                      change().oldPath
                        ? `${change().oldPath} → ${change().path}`
                        : `${change().path} (${look().label.toLowerCase()})`
                    }
                    aria-current={pathOf(change()) === props.current ? "true" : undefined}
                    class={[
                      "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-control touch:h-11",
                      { "bg-control": pathOf(change()) === props.current },
                    ]}
                    onClick={() => {
                      openFile(props.host.id, props.cwd, pathOf(change()), "diff");
                      props.onOpen();
                    }}
                    onDblClick={() => keepTab(fileTab(props.host.id, props.cwd, pathOf(change())))}
                  >
                    <span class={["w-3 shrink-0 text-center text-xs", look().color]}>
                      <span aria-hidden="true">{look().letter}</span>
                      <span class="sr-only">{look().label}</span>
                    </span>
                    <span class={["max-w-full shrink-0 truncate", { "line-through": change().kind === "deleted" }]}>
                      {change().path.slice(cut() + 1)}
                    </span>
                    <span class="min-w-0 flex-1 truncate text-xs text-muted">
                      {change().path.slice(0, Math.max(0, cut()))}
                    </span>
                    <Counts added={change().added} removed={change().removed} />
                  </button>
                </li>
              );
            }}
          </For>
        </ul>
      </div>
      <Show when={props.status.total > props.status.changes.length}>
        <p class="p-3 text-xs text-muted">{props.status.total - props.status.changes.length} more are not shown.</p>
      </Show>
    </div>
  );
}
