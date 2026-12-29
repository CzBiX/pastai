import { Show } from "solid-js";
import type { Job, Service, Subagent } from "../../protocol.gen";
import { Elapsed } from "../transcript/parts";
import { took } from "../transcript/text";
import { isRunning, type Status } from "./work";

const WORKING = "icon-[carbon--circle-dash] animate-spin text-status-working";
const DONE = "icon-[carbon--checkmark-outline] text-muted";

const STATUS: Record<Status, { icon: string; label: string }> = {
  pending: { icon: "icon-[carbon--circle-dash] text-muted", label: "Waiting to start" },
  running: { icon: WORKING, label: "Running" },
  starting: { icon: WORKING, label: "Starting" },
  ready: { icon: WORKING, label: "Ready" },
  restarting: { icon: WORKING, label: "Restarting" },
  stopping: { icon: WORKING, label: "Stopping" },
  completed: { icon: DONE, label: "Completed" },
  exited: { icon: DONE, label: "Exited" },
  failed: { icon: "icon-[carbon--error] text-status-error", label: "Failed" },
  aborted: { icon: "icon-[carbon--stop-outline] text-muted", label: "Stopped" },
  cancelled: { icon: "icon-[carbon--stop-outline] text-muted", label: "Stopped" },
};

export function WorkStatus(props: { status: Status }) {
  return (
    <span
      class={["mt-0.5 size-4 shrink-0", STATUS[props.status].icon]}
      role="img"
      aria-label={STATUS[props.status].label}
      title={STATUS[props.status].label}
    />
  );
}

/** How long something runs, or ran. */
export function WorkTime(props: { of: Subagent | Job | Service }) {
  return (
    <span class="shrink-0 text-xs text-muted tabular-nums">
      <Show when={isRunning(props.of)} fallback={took(Math.max(0, (props.of.endedAt ?? 0) - props.of.startedAt))}>
        <Elapsed since={props.of.startedAt} />
      </Show>
    </span>
  );
}
