import { createMemo, createSignal, For, Match, Show, Switch } from "solid-js";
import { joinPath } from "../lib/path";
import { createVirtualizer } from "../lib/virtual";
import type { GitChange, GitPart, GitStatus } from "../protocol.gen";
import { setDialog } from "../shell/dialog-state";
import { keepTab, openDiff } from "../state/app";
import type { Host } from "../state/host";
import { fileTab } from "../state/layout";
import { attempt } from "../state/toast";
import { isTouch } from "../state/ui";
import { IconButton } from "../ui/button";
import { Menu } from "../ui/menu";
import { CHANGE_LOOKS } from "./change-looks";
import { canDiscard, type ChangeRow, changeRows, canStage, pathsOf } from "./change-rows";
import { committing } from "./commit-bar";
import { changePanel } from "./panel-state";

/** What changed in the repository of a directory. */
export function Changes(props: {
  host: Host;
  cwd: string;
  status: GitStatus;
  /** Absolute path of the file in front. */
  current: string | undefined;
  /** The part of its changes that is shown, unless it is all of them. */
  currentPart: GitPart | undefined;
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
      <Show
        when={props.status.changes.length > 0 || props.status.staged}
        fallback={<p class="p-6 text-center text-muted">No changes</p>}
      >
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

type Row<K extends ChangeRow["kind"]> = Extract<ChangeRow, { kind: K }>;
const rowOf = <K extends ChangeRow["kind"]>(row: ChangeRow, kind: K) =>
  row.kind === kind ? (row as Row<K>) : undefined;

/** Narrower than others on touch: two of them share a row with the name of a file. */
const ACTION = "touch:h-11! touch:w-9!";

function ChangeList(props: {
  host: Host;
  cwd: string;
  status: GitStatus;
  current: string | undefined;
  currentPart: GitPart | undefined;
  onOpen: () => void;
}) {
  let scroller!: HTMLDivElement;
  const rows = createMemo(() => changeRows(props.status));
  const { items, size } = createVirtualizer(() => {
    const height = isTouch() ? 44 : 28;
    return {
      count: rows().length,
      getScrollElement: () => scroller,
      estimateSize: () => height,
      overscan: 10,
    };
  });
  const visible = createMemo(() => items().flatMap(item => rows()[item.index] ?? []));

  const [sending, setSending] = createSignal(false);
  /** omp stages what it commits: it must not be changed under it. */
  const busy = () => sending() || committing(props.host, props.status.root) !== undefined;
  /** Without a change it is about all of them. */
  const move = async (method: "git.stage" | "git.unstage", change?: GitChange) => {
    const { host } = props;
    const root = props.status.root!;
    setSending(true);
    await attempt(host.request(method, { cwd: root, paths: change && pathsOf(change) }));
    setSending(false);
    host.changes.announce(root, true);
  };
  const discard = (changes: GitChange[]) =>
    setDialog({ kind: "discard", host: props.host, root: props.status.root!, changes });

  const heading = (row: () => Row<"heading">) => {
    const discardable = () => (row().part === "unstaged" ? row().list.changes.filter(canDiscard) : []);
    return (
      <li class="flex h-7 items-center pr-1 pl-2 text-xs text-muted touch:h-11">
        <h3 class="min-w-0 flex-1 truncate font-medium">
          {row().part === "staged" ? "Staged changes" : "Changes"}{" "}
          <span class="font-normal tabular-nums">{row().list.total}</span>
        </h3>
        <Show when={discardable().length > 0}>
          <IconButton
            icon="icon-[carbon--undo]"
            label="Discard all changes"
            class={ACTION}
            disabled={busy()}
            onClick={() => discard(discardable())}
          />
        </Show>
        <Show
          when={row().part === "staged"}
          fallback={
            <Show when={row().list.changes.some(change => canStage(change) && change.kind !== "conflicted")}>
              <IconButton
                icon="icon-[carbon--add]"
                label="Stage all changes"
                class={ACTION}
                disabled={busy()}
                onClick={() => void move("git.stage")}
              />
            </Show>
          }
        >
          <IconButton
            icon="icon-[carbon--subtract]"
            label="Unstage all changes"
            class={ACTION}
            disabled={busy()}
            onClick={() => void move("git.unstage")}
          />
        </Show>
      </li>
    );
  };

  const file = (row: () => Row<"change">) => {
    const change = () => row().change;
    const look = () => CHANGE_LOOKS[change().kind];
    const cut = () => change().path.lastIndexOf("/");
    const path = () => joinPath(props.status.root!, change().path);
    const shown = () => path() === props.current && (!props.currentPart || props.currentPart === row().part);
    return (
      <li
        class={[
          "group flex items-center rounded-md pr-1 hover:bg-control",
          { "bg-control-strong/60 hover:bg-control-strong/60": shown() },
        ]}
      >
        <button
          type="button"
          title={
            change().oldPath
              ? `${change().oldPath} → ${change().path}`
              : `${change().path} (${look().label.toLowerCase()})`
          }
          aria-current={shown() ? "true" : undefined}
          class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left touch:h-11"
          onClick={() => {
            openDiff(props.host.id, props.cwd, path(), row().partial ? row().part : undefined);
            props.onOpen();
          }}
          onDblClick={() => keepTab(fileTab(props.host.id, props.cwd, path()))}
        >
          <span class={["w-3 shrink-0 text-center text-xs", look().color]}>
            <span aria-hidden="true">{look().letter}</span>
            <span class="sr-only">{look().label}</span>
          </span>
          <span class={["min-w-0 truncate", { "line-through": change().kind === "deleted" }]}>
            {change().path.slice(cut() + 1)}
          </span>
          <span class="min-w-0 flex-1 truncate text-xs text-muted">{change().path.slice(0, Math.max(0, cut()))}</span>
          <span
            class={[
              "flex shrink-0",
              // The actions take its place.
              { "can-hover:group-hover:hidden can-hover:group-has-focus-visible:hidden": row().part !== undefined },
            ]}
          >
            <Counts added={change().added} removed={change().removed} />
          </span>
        </button>
        <Show when={row().part}>
          {part => (
            <span class="flex shrink-0 can-hover:hidden can-hover:group-hover:flex can-hover:group-has-focus-visible:flex">
              <Show
                when={part() === "staged"}
                fallback={
                  <>
                    <Show when={canDiscard(change())}>
                      <IconButton
                        icon="icon-[carbon--undo]"
                        label="Discard changes"
                        class={ACTION}
                        disabled={busy()}
                        onClick={() => discard([change()])}
                      />
                    </Show>
                    <Show when={canStage(change())}>
                      <IconButton
                        icon="icon-[carbon--add]"
                        label={change().kind === "conflicted" ? "Stage as resolved" : "Stage changes"}
                        class={ACTION}
                        disabled={busy()}
                        onClick={() => void move("git.stage", change())}
                      />
                    </Show>
                  </>
                }
              >
                <IconButton
                  icon="icon-[carbon--subtract]"
                  label="Unstage changes"
                  class={ACTION}
                  disabled={busy()}
                  onClick={() => void move("git.unstage", change())}
                />
              </Show>
            </span>
          )}
        </Show>
      </li>
    );
  };

  return (
    <div ref={scroller} class="min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain">
      <div class="relative" style={{ height: `${size()}px` }}>
        <ul class="absolute inset-x-0 px-1" style={{ top: `${items()[0]?.start ?? 0}px` }} aria-label="Changed files">
          <For each={visible()} keyed={row => row.key}>
            {row => (
              <Switch>
                <Match when={rowOf(row(), "heading")}>{heading}</Match>
                <Match when={rowOf(row(), "change")}>{file}</Match>
                <Match when={rowOf(row(), "note")}>
                  {note => (
                    <li class="flex h-7 items-center px-2 text-xs text-muted touch:h-11">
                      {note().hidden} more are not shown.
                    </li>
                  )}
                </Match>
              </Switch>
            )}
          </For>
        </ul>
      </div>
    </div>
  );
}
