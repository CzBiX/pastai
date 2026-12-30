import { createEffect, createMemo, createSignal, onSettled, Show, untrack } from "solid-js";
import { RequestError } from "../lib/connection";
import { joinPath } from "../lib/path";
import type { GitBase, GitChangeKind, GitStatus } from "../protocol.gen";
import { findHost } from "../state/app";
import type { Host } from "../state/host";
import { filePath } from "../state/layout";
import { isMobile, isTouch } from "../state/ui";
import { setFilesDrawerOpen } from "../shell/sidebar-state";
import { focusedTab } from "../shell/tab-info";
import { baseName, shortPath } from "../shell/text";
import { IconButton } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Changes } from "./changes";
import { CommitBar } from "./commit-bar";
import { FileSearch } from "./file-search";
import { FileTree } from "./file-tree";
import { hasModifier, shortcut } from "./keys";
import { changePanel, panel } from "./panel-state";
import { createRefresh } from "./refresh";

/** The last answer of git, shown at once when the panel opens again. */
interface Known {
  host: Host;
  cwd: string;
  status?: GitStatus;
  error?: string;
}
const [known, setKnown] = createSignal<Known>();

/** Set until the search field took the focus it is asked to take. */
const [searchWanted, setSearchWanted] = createSignal(false);

/** Ctrl/Cmd+P opens the panel to find a file. */
export function createQuickOpen(): void {
  onSettled(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key.toLowerCase() !== "p" || !hasModifier(event) || event.shiftKey) return;
      if (!panel.root) return;
      event.preventDefault();
      changePanel(state => {
        if (!isMobile()) state.open = true;
        state.view = "files";
      });
      if (isMobile()) setFilesDrawerOpen(true);
      setSearchWanted(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  });
}

const VIEW =
  "inline-flex h-7 items-center gap-1.5 rounded-md px-2 font-medium text-muted hover:bg-hover hover:text-fg aria-pressed:bg-control-strong aria-pressed:text-fg touch:h-8 touch:px-3";

/** The files and git changes of the directory that the focused tab works in. `onOpen` runs when a file was opened. `onClose` hides it, on a phone. */
export function FilesPanel(props: { onOpen?: () => void; onClose?: () => void }) {
  const host = createMemo(() => (panel.root ? findHost(panel.root.hostId) : undefined));
  return (
    <section class="flex min-h-0 flex-1 flex-col" aria-label="Files and changes">
      <Show
        when={host()}
        keyed
        fallback={
          <>
            <Show when={props.onClose}>
              {close => (
                <div class="flex h-10 shrink-0 items-center justify-end px-2">
                  <CloseButton onClick={close()} />
                </div>
              )}
            </Show>
            <p class="p-6 text-center text-muted">Open a session to see the files of its directory.</p>
          </>
        }
      >
        {root => <Contents host={root} cwd={panel.root!.cwd} onOpen={() => props.onOpen?.()} onClose={props.onClose} />}
      </Show>
    </section>
  );
}

function CloseButton(props: { onClick: () => void }) {
  return <IconButton icon="icon-[carbon--close]" label="Hide files and changes" onClick={() => props.onClick()} />;
}

function Contents(props: { host: Host; cwd: string; onOpen: () => void; onClose: (() => void) | undefined }) {
  const [query, setQuery] = createSignal("");
  let input: HTMLInputElement | undefined;
  let onSearchKey: ((event: KeyboardEvent) => void) | undefined;

  const git = createRefresh(
    () => ({ host: props.host, cwd: props.cwd, base: panel.base }),
    async ({ host, cwd, base }: { host: Host; cwd: string; base: GitBase }, isCurrent) => {
      try {
        const status = await host.request<GitStatus>("git.status", { cwd, base });
        if (!isCurrent()) return;
        // The same answer again must not draw the lists again.
        const before = untrack(known);
        if (before?.host === host && before.cwd === cwd && JSON.stringify(before.status) === JSON.stringify(status))
          return;
        setKnown({ host, cwd, status });
      } catch (error) {
        if (isCurrent() && error instanceof RequestError && error.code !== "disconnected")
          setKnown({ host, cwd, error: error.message });
      }
    },
  );
  const current = createMemo(() => {
    const last = known();
    return last?.host === props.host && last.cwd === props.cwd ? last : undefined;
  });
  const changes = createMemo<ReadonlyMap<string, GitChangeKind>>(() => {
    const status = current()?.status;
    return new Map(status?.changes.map(change => [joinPath(status.root!, change.path), change.kind]));
  });
  const shownTab = () => {
    const tab = focusedTab();
    return tab?.kind === "file" && tab.hostId === props.host.id ? tab : undefined;
  };
  const shownFile = () => {
    const tab = shownTab();
    return tab && filePath(tab);
  };
  createEffect(searchWanted, wanted => {
    if (!wanted || !input) return;
    setSearchWanted(false);
    input.focus();
    input.select();
  });

  return (
    <>
      <div class="@container flex h-10 shrink-0 items-center gap-1 border-b border-line px-2">
        <div class="flex min-w-0 flex-1 gap-1" role="group" aria-label="View">
          <button
            type="button"
            class={VIEW}
            aria-pressed={panel.view === "files" ? "true" : "false"}
            onClick={() => changePanel(state => void (state.view = "files"))}
          >
            <span class="icon-[carbon--folder-tree] size-4 shrink-0 @max-[245px]:hidden" aria-hidden="true" />
            Files
          </button>
          <button
            type="button"
            class={VIEW}
            aria-pressed={panel.view === "changes" ? "true" : "false"}
            onClick={() => changePanel(state => void (state.view = "changes"))}
          >
            <span class="icon-[carbon--compare] size-4 shrink-0 @max-[245px]:hidden" aria-hidden="true" />
            <span class="flex items-baseline gap-1.5">
              Changes
              <Show when={current()?.status?.total}>
                {total => <span class="text-xs font-normal tabular-nums">{total()}</span>}
              </Show>
            </span>
          </button>
        </div>
        <IconButton
          icon={git.loading() ? "icon-[carbon--renew] animate-spin" : "icon-[carbon--renew]"}
          label="Refresh"
          onClick={() => {
            props.host.changes.announce(props.cwd, true);
          }}
        />
        <Show when={props.onClose}>{close => <CloseButton onClick={close()} />}</Show>
      </div>
      <p
        class="flex shrink-0 items-center gap-1.5 px-3 py-2 text-xs text-muted"
        title={shortPath(props.cwd, props.host.connection.hello()?.homeDir)}
      >
        <span class="icon-[carbon--folder] size-3.5 shrink-0" aria-hidden="true" />
        <span class="min-w-0 truncate">{baseName(props.cwd)}</span>
      </p>
      <Show
        when={panel.view === "files"}
        fallback={
          <Show
            when={current()}
            fallback={
              <div class="flex justify-center p-6 text-muted">
                <Spinner />
              </div>
            }
          >
            {last => (
              <Show
                when={last().status}
                fallback={<p class="p-6 text-center text-danger select-text">{last().error}</p>}
              >
                {status => (
                  <Changes
                    host={props.host}
                    cwd={props.cwd}
                    status={status()}
                    current={shownFile()}
                    currentPart={shownTab()?.part}
                    onOpen={() => props.onOpen()}
                  />
                )}
              </Show>
            )}
          </Show>
        }
      >
        <div class="shrink-0 border-b border-line px-2 pb-2">
          <label class="flex h-8 items-center gap-2 rounded-md border border-line bg-bg px-2 focus-within:border-accent-text touch:h-9">
            <span class="icon-[carbon--search] size-4 shrink-0 text-muted" aria-hidden="true" />
            <input
              ref={element => (input = element)}
              type="search"
              class="min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted"
              placeholder={isTouch() ? "Go to file" : `Go to file (${shortcut("P")})`}
              aria-label="Go to file"
              value={query()}
              onInput={event => setQuery(event.currentTarget.value)}
              onKeyDown={event => {
                if (event.isComposing) return;
                if (event.key === "Escape" && query()) {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                } else if (query().trim()) onSearchKey?.(event);
              }}
            />
          </label>
        </div>
        <Show
          when={query().trim()}
          fallback={
            <FileTree
              host={props.host}
              cwd={props.cwd}
              changes={changes()}
              current={shownFile()}
              onOpen={() => props.onOpen()}
            />
          }
        >
          {text => (
            <FileSearch
              host={props.host}
              cwd={props.cwd}
              query={text()}
              onKeys={handler => void (onSearchKey = handler)}
              onOpen={() => props.onOpen()}
            />
          )}
        </Show>
      </Show>
      <Show when={panel.view === "changes" && current()?.status?.repository && current()?.status}>
        {status => <CommitBar host={props.host} cwd={props.cwd} status={status()} onOpen={() => props.onOpen()} />}
      </Show>
    </>
  );
}
