import { For, Show } from "solid-js";
import type { Service, WaitedJob } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { Elapsed } from "../transcript/parts";
import { took } from "../transcript/text";
import { AgentRow } from "./agent-row";
import { WorkStatus, WorkTime } from "./status";
import { serviceStatus } from "./work";

/** What a call of the wait tool waits for. `over`: the wait ended, and this is how it left them. */
export function WaitedJobs(props: { session: Session; jobs: readonly WaitedJob[]; over: boolean }) {
  const agent = (job: WaitedJob) =>
    job.kind === "task" ? props.session.data.agents.find(({ id }) => id === job.id) : undefined;
  return (
    <ul role="list" class="max-h-80 overflow-y-auto p-1" aria-label="Waits for">
      <For each={props.jobs} keyed={job => job.id}>
        {job => (
          <li>
            <Show when={agent(job())} fallback={<JobRow job={job()} over={props.over} />}>
              {found => (
                <AgentRow
                  agent={found()}
                  onOpen={() => props.session.showPanel({ kind: "agents", agentId: found().id })}
                />
              )}
            </Show>
          </li>
        )}
      </For>
    </ul>
  );
}

/** The services a call of the wait tool waits for; they open in the list of background work, with their output. */
export function WaitedServices(props: { session: Session; services: readonly Service[] }) {
  return (
    <ul role="list" class="max-h-80 overflow-y-auto p-1" aria-label="Waits for services">
      <For each={props.services} keyed={service => service.id}>
        {service => (
          <li>
            <button
              type="button"
              class="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-hover touch:min-h-9"
              onClick={() => props.session.showPanel({ kind: "jobs" })}
            >
              <WorkStatus status={serviceStatus(service())} />
              <span class="flex min-w-0 flex-1 flex-col">
                <span class="truncate font-medium">{service().name}</span>
                <Show when={service().command}>
                  <span class="line-clamp-3 font-mono text-xs [overflow-wrap:anywhere] text-muted">
                    {service().command}
                  </span>
                </Show>
              </span>
              <WorkTime of={service()} />
              <span class="mt-0.5 icon-[carbon--chevron-right] size-4 shrink-0 text-muted" aria-hidden="true" />
            </button>
          </li>
        )}
      </For>
    </ul>
  );
}

function JobRow(props: { job: WaitedJob; over: boolean }) {
  const command = () => (props.job.title ? props.job.command : undefined);
  return (
    <div class="flex items-start gap-2 px-2 py-1.5">
      <Show when={props.over && props.job.status === "running"} fallback={<WorkStatus status={props.job.status} />}>
        <span
          class="mt-0.5 icon-[carbon--circle-dash] size-4 shrink-0 text-muted"
          role="img"
          aria-label="Still running when the wait ended"
          title="Still running when the wait ended"
        />
      </Show>
      <span class="flex min-w-0 flex-1 flex-col">
        <span class="line-clamp-2 font-medium [overflow-wrap:anywhere]">
          {props.job.title || props.job.command || props.job.id}
        </span>
        <Show when={command()}>
          <span class="line-clamp-3 font-mono text-xs [overflow-wrap:anywhere] text-muted">{command()}</span>
        </Show>
        <Show when={props.job.step}>
          <span class="line-clamp-2 text-xs [overflow-wrap:anywhere]">
            Now: <span class="font-mono">{props.job.step}</span>
          </span>
        </Show>
      </span>
      <span class="shrink-0 text-xs text-muted tabular-nums">
        <Show when={props.job.startedAt} fallback={took(props.job.durationMs ?? 0)}>
          {since => <Elapsed since={since()} />}
        </Show>
      </span>
    </div>
  );
}
