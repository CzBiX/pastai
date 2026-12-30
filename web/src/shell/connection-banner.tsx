import { createEffect, createMemo, createSignal, Match, Show, Switch } from "solid-js";
import { severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { Spinner } from "../ui/spinner";
import { setDialog } from "./dialog-state";

/** Says that the host of the focused tab is out of reach, unless it is back at once. */
export function ConnectionBanner(props: { host: Host }) {
  const [visible, setVisible] = createSignal(false);
  const status = () => props.host.connection.status();
  const lost = createMemo(() => status() !== "online");
  createEffect(lost, isLost => {
    if (!isLost) {
      setVisible(false);
      return;
    }
    const timer = setTimeout(() => setVisible(true), 1000);
    return () => clearTimeout(timer);
  });
  return (
    <div role="status">
      <Show when={visible()}>
        <p
          data-connection-banner
          class="flex h-7 items-center justify-center gap-2 border-b border-line bg-control px-2 text-warning"
        >
          <Switch
            fallback={
              <>
                <Spinner />
                <span class="min-w-0 truncate">
                  {severalHosts() ? `Reconnecting to ${props.host.name()}…` : "Reconnecting…"}
                </span>
              </>
            }
          >
            <Match when={status() === "unauthorized"}>
              <span class="min-w-0 truncate">{props.host.name()} does not accept this device any more.</span>
              <button
                type="button"
                class="shrink-0 underline hover:text-fg"
                onClick={() => setDialog({ kind: "pair", host: props.host })}
              >
                Pair again
              </button>
            </Match>
            <Match when={status() === "incompatible"}>
              <span class="min-w-0 truncate">
                {props.host.name()} runs another version of Pastai. Upgrade it, then reload the page.
              </span>
            </Match>
          </Switch>
        </p>
      </Show>
    </div>
  );
}
