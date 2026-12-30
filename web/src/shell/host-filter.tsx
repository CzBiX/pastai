import { Show } from "solid-js";
import { findHost, hosts, severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { Menu, type MenuItem } from "../ui/menu";
import { statusText } from "./current-host";
import { changeSidebar, sidebar } from "./sidebar-state";

/** The hosts the user narrowed the sidebar to; none means all. Those removed since do not count. */
const chosen = (): Host[] => sidebar.hostFilter.map(findHost).filter(host => host !== undefined);

/** The hosts whose sessions the sidebar lists. */
export function listedHosts(): readonly Host[] {
  const filter = chosen();
  return filter.length > 0 ? hosts().filter(host => filter.includes(host)) : hosts();
}

/** Narrows the sidebar to some of the hosts; nothing while there is only one. */
export function HostFilter() {
  const active = () => chosen().length > 0;
  const toggle = (host: Host) =>
    changeSidebar(state => {
      const ids = chosen().map(({ id }) => id);
      state.hostFilter = ids.includes(host.id) ? ids.filter(id => id !== host.id) : [...ids, host.id];
    });
  const items = (): MenuItem[] => [
    {
      key: "",
      label: "All hosts",
      checked: !active(),
      keepOpen: true,
      onSelect: () => changeSidebar(state => void (state.hostFilter = [])),
    },
    ...hosts().map((host, index) => ({
      key: host.id,
      label: host.name(),
      description: host.connection.status() === "online" ? undefined : statusText(host),
      icon: "icon-[carbon--bare-metal-server]",
      checked: chosen().includes(host),
      separated: index === 0,
      keepOpen: true,
      onSelect: () => toggle(host),
    })),
  ];
  return (
    <Show when={severalHosts()}>
      <Menu
        label="Filter by host"
        class={[
          "inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-hover hover:text-fg touch:size-11",
          active() ? "bg-control-strong text-fg" : "text-muted",
        ]}
        items={items()}
      >
        <span class="icon-[carbon--filter] size-4 touch:size-5" aria-hidden="true" />
      </Menu>
    </Show>
  );
}
