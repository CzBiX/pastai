import { Show } from "solid-js";
import type { Job, Subagent } from "../../protocol.gen";
import { Elapsed } from "../transcript/parts";
import { took } from "../transcript/text";
import { isRunning } from "./work";

const STATUS: Record<Subagent["status"] | Job["status"], { icon: string; label: string }> = {
  pending: { icon: "icon-[carbon--circle-dash] text-muted", label: "Waiting to start" },
  running: { icon: "icon-[carbon--circle-dash] animate-spin text-status-working", label: "Running" },
  completed: { icon: "icon-[carbon--checkmark-outline] text-muted", label: "Completed" },
  failed: { icon: "icon-[carbon--error] text-status-error", label: "Failed" },
  aborted: { icon: "icon-[carbon--stop-outline] text-muted", label: "Stopped" },
  cancelled: { icon: "icon-[carbon--stop-outline] text-muted", label: "Stopped" },
};

export function WorkStatus(props: { status: Subagent["status"] | Job["status"] }) {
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
export function WorkTime(props: { of: Subagent | Job }) {
  return (
    <span class="shrink-0 text-xs text-muted tabular-nums">
      <Show when={isRunning(props.of)} fallback={took(Math.max(0, (props.of.endedAt ?? 0) - props.of.startedAt))}>
        <Elapsed since={props.of.startedAt} />
      </Show>
    </span>
  );
}
