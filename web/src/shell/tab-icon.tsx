import { Show } from "solid-js";
import { StatusIcon } from "./status-icon";
import type { TabInfo } from "./tab-info";

/** The icon before the title of a tab. `reserve` keeps its place while a session has nothing to say. */
export function TabIcon(props: { info: TabInfo; reserve?: boolean }) {
  return (
    <Show
      when={props.info.icon}
      fallback={
        <Show when={props.reserve || props.info.status !== "idle"}>
          <StatusIcon status={props.info.status} />
        </Show>
      }
    >
      {icon => <span class={["size-4 shrink-0 text-muted", icon()]} aria-hidden="true" />}
    </Show>
  );
}

/** Marks a title whose tab has unsaved edits. */
export function UnsavedMark(props: { info: TabInfo }) {
  return (
    <Show when={props.info.unsaved}>
      <span
        class="size-2 shrink-0 rounded-full bg-warning"
        role="img"
        aria-label="Unsaved edits"
        title="Unsaved edits"
      />
    </Show>
  );
}
