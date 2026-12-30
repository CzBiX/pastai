import { Show } from "solid-js";
import { hosts } from "../state/app";
import type { Host } from "../state/host";
import { Menu, type MenuItem } from "../ui/menu";
import { statusText } from "./current-host";
import { setDialog } from "./dialog-state";
import { changeSidebar } from "./sidebar-state";

/** Names the host whose workspaces the sidebar lists, and switches to another one. */
export function HostSwitch(props: { host: Host }) {
  const online = () => props.host.connection.status() === "online";
  const choices = (): MenuItem[] =>
    hosts().map(host => ({
      key: host.id,
      label: host.name(),
      description: host.connection.status() === "online" ? undefined : statusText(host),
      icon: "icon-[carbon--bare-metal-server]",
      checked: host.id === props.host.id,
      onSelect: () => changeSidebar(state => void (state.host = host.id)),
    }));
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
    <div class="mt-3 flex items-center border-t border-line pt-2 first:mt-0 first:border-t-0 first:pt-0">
      <Menu
        label="Switch host"
        class="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left hover:bg-control aria-expanded:bg-control touch:h-11"
        items={choices()}
      >
        <span
          class={["icon-[carbon--bare-metal-server] size-4 shrink-0", online() ? "text-fg" : "text-muted"]}
          aria-hidden="true"
        />
        <span class={["min-w-0 truncate font-medium", { "text-muted": !online() }]}>{props.host.name()}</span>
        <Show when={!online()}>
          <span class="shrink-0 text-xs text-warning">{statusText(props.host)}</span>
        </Show>
        <span class="ml-auto icon-[carbon--chevron-down] size-4 shrink-0 text-muted" aria-hidden="true" />
      </Menu>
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
