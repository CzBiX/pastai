import { Show } from "solid-js";
import type { Session } from "../state/host";
import { Spinner } from "../ui/spinner";
import { Elapsed } from "./transcript/parts";
import { speed } from "./transcript/text";

/** Sets a figure apart from what is before it, and goes when the figure is hidden. */
const DOT = "before:mr-2 before:text-muted before:content-['·']";

/** Whether there is an activity to show. */
export function isActive({ data: { state } }: Session): boolean {
  return Boolean(state.activity) || state.status === "working" || state.status === "starting";
}

/** What the agent is doing, outside of the messages so that it stays in sight; a finished turn shows its time itself. */
export function Activity(props: { session: Session; class?: string; rateClass?: string }) {
  const data = () => props.session.data;
  const state = () => data().state;
  const doing = () => state().activity || state().intent;
  const timed = () => !state().activity && state().status === "working";
  const started = () => data().items.findLast(item => item.turn)?.turn!.startedAt;
  return (
    <div class={["flex min-w-0 items-center gap-2 text-sm", props.class]} role="status">
      <Spinner class="shrink-0 text-status-working" />
      <span class="line-clamp-1 min-w-0 [overflow-wrap:anywhere] touch:line-clamp-2" title={doing()}>
        {doing() || (state().status === "starting" ? "Starting" : "Working")}
      </span>
      <Show when={timed() && started()}>
        {since => (
          <span class={["shrink-0 whitespace-nowrap", DOT]}>
            <Elapsed since={since()} />
          </span>
        )}
      </Show>
      <Show when={timed() && data().rate}>
        {rate => (
          // Not announced: it changes every second.
          <span
            class={["shrink-0 whitespace-nowrap tabular-nums", DOT, props.rateClass]}
            title="Generation speed"
            aria-hidden="true"
          >
            {speed(rate())}
          </span>
        )}
      </Show>
    </div>
  );
}
