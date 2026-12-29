import { For, Show } from "solid-js";
import { severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { Menu, type MenuItem } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { statusText } from "./current-host";
import { setDialog } from "./dialog-state";
import type { WorkspaceSessions } from "./session-groups";
import { changeSidebar, sidebar } from "./sidebar-state";
import { WorkspaceGroup } from "./workspace-group";

/** The workspaces of a host, below its name when there are several. While searching it is always unfolded. */
export function HostGroup(props: { host: Host; workspaces: WorkspaceSessions[]; searching: boolean }) {
  const status = () => props.host.connection.status();
  const open = () => !severalHosts() || props.searching || !sidebar.folded[props.host.id];
  const visible = () => !severalHosts() || !props.searching || props.workspaces.length > 0;
  /** Its status says what became of the others. */
  const loading = () =>
    !props.host.list.loaded && (!severalHosts() || status() === "connecting" || status() === "online");
  return (
    <Show when={visible()}>
      <section
        class={{ "mt-3 border-t border-line pt-2 first:mt-0 first:border-t-0 first:pt-0": severalHosts() }}
        aria-label={severalHosts() ? props.host.name() : undefined}
      >
        <Show when={severalHosts()}>
          <Header host={props.host} open={open()} />
        </Show>
        <Show when={open()}>
          <Show when={loading()}>
            <div class="flex justify-center p-6 text-muted">
              <Spinner />
            </div>
          </Show>
          <For each={props.workspaces} keyed={group => group.path}>
            {group => <WorkspaceGroup host={props.host} group={group()} searching={props.searching} />}
          </For>
          <Show when={props.host.list.loaded && !props.searching && props.workspaces.length === 0}>
            <p class={["text-center text-muted", severalHosts() ? "p-3" : "p-6"]}>No sessions yet</p>
          </Show>
        </Show>
      </section>
    </Show>
  );
}

function Header(props: { host: Host; open: boolean }) {
  const online = () => props.host.connection.status() === "online";
  const actions = (): MenuItem[] => {
    const { host } = props;
    return [
      ...(host.connection.status() === "unauthorized"
        ? [
            {
              label: "Pair again",
              icon: "icon-[carbon--link]",
              onSelect: () => setDialog({ kind: "pair", host }),
            },
          ]
        : []),
      {
        label: "New session",
        icon: "icon-[carbon--add]",
        disabled: !online(),
        onSelect: () => setDialog({ kind: "session", host }),
      },
      {
        label: "Add workspace",
        icon: "icon-[carbon--folder-add]",
        disabled: !online(),
        onSelect: () => setDialog({ kind: "workspace", host }),
      },
      {
        label: "Host settings",
        icon: "icon-[carbon--settings]",
        separated: true,
        onSelect: () => setDialog({ kind: "host", host }),
      },
    ];
  };
  return (
    <div class="flex items-center">
      <button
        type="button"
        class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-control touch:h-11"
        aria-expanded={props.open ? "true" : "false"}
        title={`${props.host.name()}\n${props.host.record.url}`}
        onClick={() =>
          changeSidebar(state => {
            const { id } = props.host;
            if (state.folded[id]) delete state.folded[id];
            else state.folded[id] = true;
          })
        }
      >
        <span
          class={["icon-[carbon--bare-metal-server] size-4 shrink-0", online() ? "text-fg" : "text-muted"]}
          aria-hidden="true"
        />
        <span class={["min-w-0 truncate font-medium", { "text-muted": !online() }]}>{props.host.name()}</span>
        <Show when={!online()}>
          <span class="shrink-0 text-xs text-warning">{statusText(props.host)}</span>
        </Show>
        <span
          class={[
            "ml-auto icon-[carbon--chevron-right] size-4 shrink-0 text-muted transition-transform",
            { "rotate-90": props.open },
          ]}
          aria-hidden="true"
        />
      </button>
      <Menu
        label="Host actions"
        class="inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-control hover:text-fg touch:size-11"
        items={actions()}
      >
        <span class="icon-[carbon--overflow-menu-horizontal] size-4" aria-hidden="true" />
      </Menu>
    </div>
  );
}
