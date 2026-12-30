import { createMemo, createSignal, For, Show } from "solid-js";
import type { Host } from "../state/host";
import { attempt } from "../state/toast";
import { IconButton } from "../ui/button";
import { Menu } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { statusText } from "./current-host";
import { terminalActions } from "./session-actions";
import { inOrder, type WorkspaceSessions } from "./session-groups";
import { SessionList } from "./session-row";
import { changeSidebar, sidebar, startSession } from "./sidebar-state";
import { TerminalRow } from "./terminal-row";
import { baseName, parentPath, shortPath } from "./text";

/**
 * A workspace with its terminals and sessions. While searching for sessions it is always unfolded.
 * `named` shows its host, to tell it from those of other hosts, and `located` the directory it is in.
 */
export function WorkspaceGroup(props: {
  host: Host;
  group: WorkspaceSessions;
  searching: boolean;
  named: boolean;
  located: boolean;
}) {
  const [starting, setStarting] = createSignal(false);
  const key = () => `${props.host.id}:${props.group.path}`;
  const open = () => props.searching || !sidebar.folded[key()];
  const sessions = createMemo(() => {
    if (!open()) return [];
    const { host } = props;
    return props.group.sessions.toSorted(inOrder).map(session => ({ host, session }));
  });
  const terminals = createMemo(() =>
    open() && !props.searching
      ? Object.values(props.host.terminals.list.terminals).filter(terminal => terminal.cwd === props.group.path)
      : [],
  );
  const start = async () => {
    setStarting(true);
    await attempt(startSession(props.host, props.group.path));
    setStarting(false);
  };
  return (
    <section
      class="mt-3 first-of-type:mt-0"
      aria-label={[baseName(props.group.path), props.named ? props.host.name() : ""].filter(Boolean).join(" · ")}
    >
      <div class="flex items-center">
        <button
          type="button"
          class="flex h-7 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-hover touch:h-9"
          aria-expanded={open() ? "true" : "false"}
          title={props.group.path}
          onClick={() =>
            changeSidebar(state => {
              if (state.folded[key()]) delete state.folded[key()];
              else state.folded[key()] = true;
            })
          }
        >
          <span
            class={[
              "icon-[carbon--chevron-right] size-4 shrink-0 text-muted transition-transform",
              { "rotate-90": open() },
            ]}
            aria-hidden="true"
          />
          <span
            class={[
              "truncate text-[13px]/5 font-medium text-muted touch:text-sm",
              props.located ? ["shrink-0", props.named ? "max-w-[45%]" : "max-w-[70%]"] : "min-w-0",
            ]}
          >
            {baseName(props.group.path)}
          </span>
          <Show when={props.located}>
            <span class="min-w-0 truncate text-xs text-muted">
              {shortPath(parentPath(props.group.path), props.host.connection.hello()?.homeDir)}
            </span>
          </Show>
          <Show when={props.named}>
            <span
              class={[
                "ml-auto flex shrink-0 items-center gap-1 text-xs",
                props.located ? "max-w-[30%]" : "max-w-[50%]",
                props.host.connection.status() === "online" ? "text-muted" : "text-warning",
              ]}
              title={`${props.host.name()} · ${statusText(props.host)}`}
            >
              <span class="icon-[carbon--bare-metal-server] size-3 shrink-0" aria-hidden="true" />
              <span class="min-w-0 truncate">{props.host.name()}</span>
            </span>
          </Show>
        </button>
        <Show when={props.group.path}>
          <Menu
            label="Workspace actions"
            class="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-hover hover:text-fg touch:size-9"
            items={[
              ...terminalActions(props.host, props.group.path),
              ...(props.group.added
                ? [
                    {
                      label: "Remove workspace",
                      description: "Keeps the directory and its sessions",
                      icon: "icon-[carbon--subtract-alt]",
                      onSelect: () => void attempt(props.host.request("workspaces.remove", { path: props.group.path })),
                    },
                  ]
                : []),
            ]}
          >
            <span class="icon-[carbon--overflow-menu-horizontal] size-4" aria-hidden="true" />
          </Menu>
        </Show>
        <Show when={props.group.path}>
          <Show
            when={!starting()}
            fallback={
              <span class="flex size-7 items-center justify-center touch:size-9">
                <Spinner />
              </span>
            }
          >
            <IconButton icon="icon-[carbon--add]" label="New session" onClick={() => void start()} />
          </Show>
        </Show>
      </div>
      <ul>
        <For each={terminals()} keyed={terminal => terminal.id}>
          {terminal => <TerminalRow host={props.host} terminal={terminal()} />}
        </For>
      </ul>
      <SessionList sessions={sessions()} first={props.searching ? 20 : 5} />
    </section>
  );
}
