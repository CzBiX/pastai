import { For, Show } from "solid-js";
import { hosts, severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { FIELD } from "../ui/field";
import { statusText } from "./current-host";

/** Chooses the host of a dialog; nothing while there is only one. */
export function HostSelect(props: { host: Host; onChange: (host: Host) => void }) {
  return (
    <Show when={severalHosts()}>
      <label class="flex flex-col gap-2 text-muted">
        Host
        <select
          class={FIELD}
          onChange={event => {
            const host = hosts()[event.currentTarget.selectedIndex];
            if (host) props.onChange(host);
          }}
        >
          <For each={hosts()} keyed={host => host.id}>
            {host => (
              <option selected={host().id === props.host.id} disabled={host().connection.status() !== "online"}>
                {host().name()}
                {host().connection.status() === "online" ? "" : ` (${statusText(host())})`}
              </option>
            )}
          </For>
        </select>
      </label>
    </Show>
  );
}
