import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import type { Advisor, AdvisorStatus } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { attempt } from "../../state/toast";

const STATUS: Record<AdvisorStatus, string> = {
  running: "on",
  paused: "paused",
  quota_exhausted: "quota exhausted",
  error: "failed",
  no_model: "no model assigned",
};

/** One color for all advisors, chosen as in omp's status line: a problem wins. */
function color(advisors: Advisor[]): string {
  const has = (status: AdvisorStatus) => advisors.some(advisor => advisor.status === status);
  if (has("error")) return "text-status-error";
  if (has("quota_exhausted")) return "text-warning";
  return has("running") ? "text-status-ready" : "text-muted";
}

function describe({ name, status, model }: Advisor): string {
  // omp's name for the advisor when none are configured by name.
  const title = name === "default" ? "Advisor" : `Advisor ${name}`;
  return `${title}: ${STATUS[status]}${model ? ` (${model.provider}/${model.id})` : ""}`;
}

/**
 * Turns the second model that reviews the turns on and off, and shows whether it can. omp keeps
 * the choice in its process: nothing is shown without one.
 */
export function AdvisorButton(props: { session: Session; class?: JSX.ClassValue }) {
  const state = () => props.session.data.state;
  const advisors = () => state().advisors ?? [];
  const on = () => advisors().length > 0;
  return (
    <Show when={state().running}>
      <button
        type="button"
        aria-label="Advisor"
        aria-pressed={on() ? "true" : "false"}
        title={on() ? `${advisors().map(describe).join("\n")}\nClick to turn off` : "Advisor: off\nClick to turn on"}
        onClick={() => void attempt(props.session.call("prompt", { text: on() ? "/advisor off" : "/advisor on" }))}
        class={[
          "inline-flex size-7 shrink-0 items-center justify-center rounded-md hover:bg-control touch:size-11",
          color(advisors()),
          props.class,
        ]}
      >
        <span
          class={["size-4 touch:size-5", on() ? "icon-[carbon--view]" : "icon-[carbon--view-off]"]}
          aria-hidden="true"
        />
      </button>
    </Show>
  );
}
