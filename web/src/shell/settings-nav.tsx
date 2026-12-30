import type { JSX } from "@solidjs/web";
import { For, Show } from "solid-js";
import { hosts } from "../state/app";
import { statusText } from "./current-host";
import { type DialogState, setDialog } from "./dialog-state";

const hostOf = (state: DialogState) => ("host" in state ? state.host : undefined);

/** The pages of the settings, beside the one that is open. A phone has no room for it; `Settings` links to them there. */
export function SettingsNav(props: { current: DialogState }) {
  return (
    <nav
      aria-label="Settings pages"
      class="flex w-44 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line pr-3"
    >
      <Item current={props.current} to={{ kind: "settings" }}>
        General
      </Item>
      <Item current={props.current} to={{ kind: "shortcuts" }}>
        Keyboard shortcuts
      </Item>
      <h3 class="mt-4 mb-1 px-2.5 text-xs font-medium text-muted">Hosts</h3>
      <For each={hosts()} keyed={host => host.id}>
        {host => (
          <Item current={props.current} to={{ kind: "host", host: host() }}>
            {host().name()}
            <Show when={host().connection.status() !== "online"}>
              <span class="block truncate text-xs font-normal text-muted">{statusText(host())}</span>
            </Show>
          </Item>
        )}
      </For>
      <Item current={props.current} to={{ kind: "pair" }}>
        Add host
      </Item>
    </nav>
  );
}

function Item(props: { current: DialogState; to: DialogState; children: JSX.Element }) {
  const isOpen = () => props.current.kind === props.to.kind && hostOf(props.current) === hostOf(props.to);
  /** Pairing a host again is a part of its page. */
  const isCurrent = () =>
    isOpen() ||
    (props.current.kind === "pair" && props.to.kind === "host" && hostOf(props.current) === hostOf(props.to));
  return (
    <button
      type="button"
      aria-current={isCurrent() ? "page" : undefined}
      // Opening the same page anew would lose what is typed there.
      onClick={() => !isOpen() && setDialog(props.to)}
      class={[
        "min-h-8 shrink-0 rounded-md px-2.5 py-1 text-left -outline-offset-2 touch:min-h-9",
        isCurrent() ? "bg-control-strong font-medium" : "hover:bg-hover",
      ]}
    >
      <span class="block truncate">{props.children}</span>
    </button>
  );
}
