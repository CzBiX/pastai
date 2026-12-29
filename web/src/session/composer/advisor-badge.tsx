import type { JSX } from "@solidjs/web";
import { Show } from "solid-js";
import type { Advisor, AdvisorStatus } from "../../protocol.gen";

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

/** Shows that a second model reviews the turns, and whether it can; nothing while the advisor is off. */
export function AdvisorBadge(props: { advisors: Advisor[] | undefined; class?: JSX.ClassValue }) {
  return (
    <Show when={props.advisors?.length ? props.advisors : undefined}>
      {advisors => (
        <span
          class={["-ml-1 inline-flex shrink-0 items-center pr-1 touch:ml-0", color(advisors()), props.class]}
          title={advisors().map(describe).join("\n")}
        >
          <span class="icon-[carbon--view] size-4" role="img" aria-label={advisors().map(describe).join(", ")} />
        </span>
      )}
    </Show>
  );
}
