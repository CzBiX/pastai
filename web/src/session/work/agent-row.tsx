import { Show } from "solid-js";
import type { Subagent } from "../../protocol.gen";
import { dollars } from "../figures";
import { RetryWait } from "../transcript/parts";
import { tokens } from "../transcript/text";
import { WorkStatus, WorkTime } from "./status";
import { depth, modelName } from "./work";

/** What kind of agent it is and what it used. */
export const agentFacts = ({ agent, model, tools, tokens: used, cost }: Subagent): string =>
  [
    agent,
    model && modelName(model),
    tools && `${tools} tool call${tools === 1 ? "" : "s"}`,
    used && `${tokens(used)} tokens`,
    cost && dollars(cost),
  ]
    .filter(Boolean)
    .join(" · ");

/** A subagent in a list; it opens to its conversation. `nested` moves it below the one that started it. */
export function AgentRow(props: { agent: Subagent; nested?: boolean; onOpen: () => void }) {
  return (
    <button
      type="button"
      class="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover touch:min-h-9"
      style={{ "padding-left": props.nested ? `${8 + 20 * Math.min(4, depth(props.agent))}px` : undefined }}
      onClick={() => props.onOpen()}
    >
      <WorkStatus status={props.agent.status} />
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="flex min-w-0 items-baseline gap-2">
          <span class="max-w-full shrink-0 truncate font-medium">{props.agent.id}</span>
          <span class="min-w-0 truncate text-muted">{props.agent.task}</span>
        </span>
        <Show
          when={props.agent.retry}
          fallback={
            <Show when={props.agent.activity}>
              <span class="truncate text-xs">{props.agent.activity}</span>
            </Show>
          }
        >
          {retry => <RetryWait retry={retry()} class="truncate text-xs" />}
        </Show>
        <span class="truncate text-xs text-muted tabular-nums">{agentFacts(props.agent)}</span>
      </span>
      <WorkTime of={props.agent} />
      <span class="mt-0.5 icon-[carbon--chevron-right] size-4 shrink-0 text-muted" aria-hidden="true" />
    </button>
  );
}
