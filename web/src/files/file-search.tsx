import { createEffect, createSignal, For, Show } from "solid-js";
import type { FileSearchResult } from "../protocol.gen";
import { openFile } from "../state/app";
import type { Host } from "../state/host";
import { Spinner } from "../ui/spinner";

const DELAY = 120;

/** The files whose path matches a query. Arrow keys and Enter come from the input through `onKeys`. */
export function FileSearch(props: {
  host: Host;
  cwd: string;
  query: string;
  onKeys: (handler: ((event: KeyboardEvent) => void) | undefined) => void;
  onOpen: () => void;
}) {
  const [result, setResult] = createSignal<FileSearchResult & { error?: string }>();
  const [active, setActive] = createSignal(0);
  let list: HTMLDivElement | undefined;
  createEffect(
    () => ({
      host: props.host,
      cwd: props.cwd,
      query: props.query,
      online: props.host.connection.status() === "online",
    }),
    ({ host, cwd, query, online }) => {
      if (!online) return;
      let current = true;
      const timer = setTimeout(() => {
        host.request<FileSearchResult>("files.search", { cwd, query }).then(
          found => {
            if (!current) return;
            setResult(found);
            setActive(0);
          },
          (error: Error) => current && setResult({ paths: [], error: error.message }),
        );
      }, DELAY);
      return () => {
        current = false;
        clearTimeout(timer);
      };
    },
  );
  const open = (path: string | undefined) => {
    if (!path) return;
    openFile(props.host.id, props.cwd, path);
    props.onOpen();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const paths = result()?.paths ?? [];
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (event.key === "Enter") open(paths[active()]);
    else if (step) {
      const next = Math.min(paths.length - 1, Math.max(0, active() + step));
      setActive(next);
      list?.children[next]?.scrollIntoView({ block: "nearest" });
    } else return;
    event.preventDefault();
  };
  createEffect(
    () => props.onKeys,
    onKeys => {
      onKeys(onKeyDown);
      return () => onKeys(undefined);
    },
  );
  return (
    <div class="min-h-0 flex-1 overflow-y-auto overscroll-contain px-1 pb-3">
      <Show
        when={result()}
        fallback={
          <div class="flex justify-center p-6 text-muted">
            <Spinner />
          </div>
        }
      >
        {found => (
          <>
            <div ref={element => (list = element)} role="listbox" aria-label="Matching files">
              <For each={found().paths}>
                {(path, index) => {
                  const cut = path.lastIndexOf("/");
                  return (
                    <div
                      role="option"
                      aria-selected={active() === index() ? "true" : "false"}
                      title={path}
                      class={[
                        "flex min-h-7 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-hover touch:min-h-9",
                        { "bg-hover": active() === index() },
                      ]}
                      onClick={() => open(path)}
                    >
                      <span class="icon-[carbon--document] size-4 shrink-0 text-muted" aria-hidden="true" />
                      <span class="flex min-w-0 items-baseline gap-2">
                        <span class="max-w-full shrink-0 truncate">{path.slice(cut + 1)}</span>
                        <span class="min-w-0 truncate text-xs text-muted">{path.slice(0, Math.max(0, cut))}</span>
                      </span>
                    </div>
                  );
                }}
              </For>
            </div>
            <Show when={found().error ?? (found().paths.length === 0 ? "No matching files" : undefined)}>
              {text => <p class="p-6 text-center text-muted">{text()}</p>}
            </Show>
            <Show when={found().truncated}>
              <p class="p-2 text-xs text-muted">The directory has more files than were searched.</p>
            </Show>
          </>
        )}
      </Show>
    </div>
  );
}
