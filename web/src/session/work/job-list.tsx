import { createSignal, For, Show } from "solid-js";
import type { Job } from "../../protocol.gen";
import type { Session } from "../../state/host";
import { Output } from "../transcript/parts";
import { plainText } from "../transcript/text";
import { WorkStatus, WorkTime } from "./status";
import { StopButton } from "./stop-button";
import { isRunning } from "./work";

/** Tool calls that go on in the background. A single one is open. */
export function JobList(props: { session: Session }) {
  const jobs = () => props.session.data.jobs;
  return (
    <Show when={jobs().length > 0} fallback={<p class="text-muted">No background tasks</p>}>
      <ul class="flex flex-col gap-2">
        <For each={jobs()} keyed={job => job.id}>
          {job => <JobRow session={props.session} job={job()} initial={jobs().length === 1} />}
        </For>
      </ul>
    </Show>
  );
}

function JobRow(props: { session: Session; job: Job; initial: boolean }) {
  const [toggled, setToggled] = createSignal<boolean>();
  const open = () => toggled() ?? props.initial;
  const output = () => plainText(props.job.output ?? "").trimEnd();
  const facts = () =>
    [
      props.job.kind,
      props.job.owner && `by ${props.job.owner}`,
      props.job.exitCode && `exit code ${props.job.exitCode}`,
    ]
      .filter(Boolean)
      .join(" · ");
  return (
    <li class="overflow-hidden rounded-lg border border-line">
      <div class="flex items-center gap-2 pr-2">
        <button
          type="button"
          aria-expanded={open() ? "true" : "false"}
          class="flex min-w-0 flex-1 items-start gap-2 px-3 py-2 text-left hover:bg-control touch:min-h-11"
          onClick={() => setToggled(!open())}
        >
          <WorkStatus status={props.job.status} />
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate font-medium">{props.job.title || props.job.command || props.job.id}</span>
            <span class="flex gap-2 text-xs text-muted">
              <span class="min-w-0 truncate">{facts()}</span>
              <WorkTime of={props.job} />
            </span>
          </span>
          <span
            class={[
              "mt-0.5 icon-[carbon--chevron-right] size-4 shrink-0 text-muted transition-transform duration-100",
              { "rotate-90": open() },
            ]}
            aria-hidden="true"
          />
        </button>
        <Show when={isRunning(props.job)}>
          <StopButton
            label={`Stop ${props.job.title || props.job.id}`}
            onStop={() => props.session.call("job.stop", { jobId: props.job.id })}
          />
        </Show>
      </div>
      <Show when={open()}>
        <div class="flex flex-col divide-y divide-line border-t border-line">
          <Show when={props.job.command}>{command => <Output label="Command" text={command()} />}</Show>
          <Show when={output()} fallback={<p class="px-3 py-2 text-xs text-muted">No output</p>}>
            {text => <Output tail text={text()} />}
          </Show>
        </div>
      </Show>
    </li>
  );
}
