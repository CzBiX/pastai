import { createEffect, createMemo, createSignal, Show } from "solid-js";
import type { Host } from "../state/host";
import { Spinner } from "../ui/spinner";

/** Says that the daemon is out of reach, unless it is back at once. */
export function ConnectionBanner(props: { host: Host }) {
  const [visible, setVisible] = createSignal(false);
  const lost = createMemo(() => props.host.connection.status() !== "online");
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
          class="flex h-7 items-center justify-center gap-2 border-b border-line bg-control text-warning"
        >
          <Spinner />
          Reconnecting…
        </p>
      </Show>
    </div>
  );
}
