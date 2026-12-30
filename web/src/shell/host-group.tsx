import { For, Show } from "solid-js";
import { severalHosts } from "../state/app";
import type { Host } from "../state/host";
import { Spinner } from "../ui/spinner";
import type { WorkspaceSessions } from "./session-groups";
import { WorkspaceGroup } from "./workspace-group";

/** The workspaces of a host. While searching, its name is above them when there are several hosts. */
export function HostGroup(props: { host: Host; workspaces: WorkspaceSessions[]; searching: boolean }) {
  const status = () => props.host.connection.status();
  const named = () => severalHosts() && props.searching;
  /** Its status says what became of the others. */
  const loading = () =>
    !props.host.list.loaded && (!severalHosts() || status() === "connecting" || status() === "online");
  return (
    <Show when={!named() || props.workspaces.length > 0}>
      <section
        class={{ "mt-3 border-t border-line pt-2 first:mt-0 first:border-t-0 first:pt-0": named() }}
        aria-label={severalHosts() ? props.host.name() : undefined}
      >
        <Show when={named()}>
          <h2 class="flex h-8 items-center gap-2 px-2 font-medium">
            <span class="icon-[carbon--bare-metal-server] size-4 shrink-0" aria-hidden="true" />
            <span class="min-w-0 truncate">{props.host.name()}</span>
          </h2>
        </Show>
        <Show when={loading()}>
          <div class="flex justify-center p-6 text-muted">
            <Spinner />
          </div>
        </Show>
        <For each={props.workspaces} keyed={group => group.path}>
          {group => <WorkspaceGroup host={props.host} group={group()} searching={props.searching} />}
        </For>
        <Show when={props.host.list.loaded && !props.searching && props.workspaces.length === 0}>
          <p class="p-6 text-center text-muted">No sessions yet</p>
        </Show>
      </section>
    </Show>
  );
}
